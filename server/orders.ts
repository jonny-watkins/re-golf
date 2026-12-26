import express, { type Express, type Request, type Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { reportError } from './error-monitor.js';
import type { OrderRow, PaymentEvent, Payments } from './payments.js';
import { rateLimit } from 'express-rate-limit';
import { missing, must } from './db.js';
import { checkOpenDisputes, closeDispute, type DisputeOutcome } from './card-dispute.js';
import { claimRelease, definitelyNotPaid, unclaimRelease } from './payout-claim.js';
import { normalisePhoto } from './images.js';
import { maxPhotoBytes } from '../shared/listings.js';
import { chosenPostage, postageOptions } from './postage.js';
import type { Sendcloud } from './sendcloud.js';
import { buyLabels, cancelUnusedLabels } from './labels.js';
import { labelTracking } from './seller-label.js';
import { followParcels } from './parcel-tracking.js';

type Authenticate = (req: Request) => Promise<{ db: SupabaseClient; user: User }>;
const orderColumns =
  'id,listing_id,buyer_id,seller_id,title,item_pence,fee_pence,delivery_pence,total_pence,status,funds,expires_at,paid_at,dispatch_by,dispatched_at,tracking,delivered_at,release_at,completed_at,issue,created_at';
const returnColumns = ',return_address,return_by,return_tracking,return_posted_at,return_escalated_at';
const partialColumns = ',partial_offer_pence,partial_item_pence,partial_refund_pence,return_label_at';
const postageColumns = ',postage_name';
const labelColumns = ',label_at,label_cancelled_at';
// Settling a reported problem: these go to order_return, the rest to order_action.
const returnActions = [
  'withdraw',
  'refund',
  'request_return',
  'return_posted',
  'escalate',
  'offer_partial',
  'accept_partial',
  'decline_partial',
];

/** A prepaid return label: a PDF or a PNG/JPEG image (some carriers give a QR code to show instead). */
export const maxLabelBytes = 2 * 1024 * 1024;
export function labelType(bytes: Buffer) {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}
const labelExtension: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };

// The database functions raise short, user-safe messages with these codes.
const statusByCode: Record<string, number> = {
  '55000': 503,
  '42501': 403,
  P0002: 404,
  '23505': 409,
  '23514': 409,
  '22023': 400,
  P0001: 429,
};
function check<T>(result: { data: T; error: { code?: string; message?: string } | null }): T {
  const { error } = result;
  if (!error) return result.data;
  const status = statusByCode[error.code || ''];
  if (status) throw new HttpError(status, error.message || 'This order action is unavailable.');
  throw new HttpError(503, 'Orders could not be loaded or updated. Please try again.');
}

export const issuePhotoPath = (order: string, photo: string) => `issues/${order}/${photo}.webp`;
/** Sends a stored problem photo. The caller has already checked who is asking. */
export async function sendIssuePhoto(admin: SupabaseClient, order: string, photo: string, res: Response) {
  const file = await admin.storage.from('listing-photos').download(issuePhotoPath(order, photo));
  if (file.error) throw new HttpError(404, 'Photo not found.');
  res.set('Cache-Control', 'private, max-age=86400');
  res.type('image/webp').send(Buffer.from(await file.data.arrayBuffer()));
}

/** Registered before the JSON parser: signature checks need the exact bytes Stripe sent. */
export function paymentWebhook(app: Express, admin: SupabaseClient, payments: Payments) {
  app.post('/api/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    let event: PaymentEvent;
    try {
      event = payments.parseEvent(
        Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        req.get('stripe-signature') || '',
      );
    } catch {
      res.status(400).json({ error: 'Invalid webhook signature.' });
      return;
    }
    // Any failure below returns 500, so the provider retries; handlers are repeat-safe.
    await handlePaymentEvent(admin, event, payments);
    res.json({ received: true });
  });
}

export async function handlePaymentEvent(
  admin: SupabaseClient,
  event: PaymentEvent,
  payments?: Pick<Payments, 'disputeResult'>,
) {
  if (event.type === 'paid') {
    const order = must(
      await admin.from('orders').select('id,total_pence').eq('id', event.orderId).maybeSingle(),
      'Order lookup',
    );
    if (!order) {
      reportError('Payment event for unknown order', undefined, { event: event.id });
      return;
    }
    if (event.amount !== order.total_pence || event.currency !== 'gbp')
      throw new Error(`Payment amount mismatch for order ${order.id}`);
    if (event.address) {
      const a = event.address;
      const saved = await admin.from('order_addresses').upsert(
        {
          order_id: order.id,
          name: a.name.slice(0, 120),
          line1: a.line1.slice(0, 120),
          line2: a.line2?.slice(0, 120) || null,
          city: (a.city || '-').slice(0, 80),
          postcode: a.postcode.slice(0, 12),
        },
        { onConflict: 'order_id' },
      );
      // A missing address must not block recording the payment; support can recover it from the provider.
      if (saved.error) reportError('Delivery address could not be saved for order', undefined, { order: order.id });
    }
    must(
      await admin.rpc('order_system', {
        p_action: 'payment_succeeded',
        p_order: order.id,
        p_ref: event.paymentRef,
        p_event: event.id,
      }),
      'Payment confirmation',
    );
  } else if (event.type === 'failed') {
    const result = await admin.rpc('order_system', {
      p_action: 'payment_failed',
      p_order: event.orderId,
      p_ref: null,
      p_event: event.id,
    });
    if (result.error && result.error.code !== 'P0002') throw new Error('Payment failure handling failed');
  } else if (event.type === 'account') {
    must(
      await admin
        .from('seller_accounts')
        .update({ payouts_enabled: event.payoutsEnabled })
        .eq('provider_account', event.account),
      'Payout account update',
    );
  } else if (event.type === 'chargeback') {
    const order = must(
      await admin.from('orders').select('id').eq('payment_ref', event.paymentRef).maybeSingle(),
      'Order lookup',
    );
    if (!order) {
      reportError('Card dispute for unknown payment', undefined, { event: event.id });
      return;
    }
    must(
      await admin.rpc('order_system', {
        p_action: 'chargeback',
        p_order: order.id,
        p_ref: event.disputeRef,
        p_event: event.id,
      }),
      'Card dispute handling',
    );
    // If the seller has been, or is about to be, paid, stop or take back the payout. Repeat-safe.
    const clawback = await admin.rpc('order_clawback', {
      p_action: 'start',
      p_order: order.id,
      p_ref: event.disputeRef,
      p_refund: false,
    });
    if (clawback.error && !['PGRST202', '42883'].includes(clawback.error.code || ''))
      throw new Error('Payout clawback failed');
  } else if (event.type === 'chargeback_closed') {
    const order = must(
      await admin.from('orders').select('id').eq('payment_ref', event.paymentRef).maybeSingle(),
      'Order lookup',
    );
    if (!order) {
      reportError('Card dispute decision for unknown payment', undefined, { event: event.id });
      return;
    }
    // The bank has decided (rule PAY-09). A refusal fails this message, so the provider sends it again.
    // A win is checked against every dispute on the payment: another may still be open, or lost.
    let decided: { disputeRef: string; outcome: DisputeOutcome } | null = event;
    if (event.outcome === 'won' && payments) decided = await payments.disputeResult(event.paymentRef);
    if (decided) await closeDispute(admin, order.id, decided.outcome, decided.disputeRef, event.id);
  }
}

/**
 * Applies the time rules, then performs the money movements the database has
 * decided on. Safe to run repeatedly and concurrently: the provider calls are
 * idempotent per order, and the database only accepts each outcome once.
 */
export async function settleOrders(
  admin: SupabaseClient,
  payments: Payments,
  sendcloud: Pick<Sendcloud, 'createLabel' | 'cancel' | 'tracking'> | null = null,
) {
  const swept = must(await admin.rpc('order_sweep'), 'Order sweep') as Record<string, number>;
  // Postage labels: buy one for each newly paid order, and cancel those of orders cancelled unposted.
  // Then the carrier's tracking moves labelled orders on to posted and delivered (rule ORD-19).
  const labels = {
    labels_bought: 0,
    labels_cancelled: 0,
    labels_failed: 0,
    tracked_posted: 0,
    tracked_delivered: 0,
    tracking_failed: 0,
  };
  if (sendcloud) {
    for (const work of [buyLabels, cancelUnusedLabels, followParcels])
      await work(admin, sendcloud).then(
        done => {
          for (const [key, count] of Object.entries(done)) labels[key as keyof typeof labels] += count;
        },
        error => reportError('Postage label run failed', error),
      );
  }
  const columns =
    'id,listing_id,buyer_id,seller_id,title,item_pence,fee_pence,delivery_pence,total_pence,status,funds,created_at,expires_at,checkout_ref,payment_ref';
  const result = {
    ...swept,
    ...(sendcloud ? labels : {}),
    reversed: 0,
    refunded: 0,
    partially_refunded: 0,
    released: 0,
    awaiting_payout_setup: 0,
    failed: 0,
  };
  // A card dispute the bank has decided, whose message never arrived, is picked up here.
  await checkOpenDisputes(admin, payments).catch(error => reportError('Card dispute check failed', error));
  // Payouts being taken back come first: a refund may be waiting on the money returning.
  const reversals = must(
    await admin
      .from('orders')
      .select(columns + ',transfer_ref,reversal_ref')
      .eq('funds', 'reversal_due')
      .order('updated_at')
      .limit(50),
    'Reversal queue',
  ) as unknown as OrderRow[];
  for (const order of reversals) {
    try {
      const ref = await payments.reverseTransfer(order);
      must(
        await admin.rpc('order_clawback', { p_action: 'reversed', p_order: order.id, p_ref: ref, p_refund: false }),
        'Reversal record',
      );
      result.reversed++;
    } catch (error) {
      result.failed++;
      reportError('Payout reversal failed for order', error, { order: order.id });
    }
  }
  const refundQueue = (select: string) =>
    admin.from('orders').select(select).eq('funds', 'refund_due').order('updated_at').limit(50);
  // Where a card dispute stands arrives with a later migration; until then no order has one recorded.
  let owed = await refundQueue(columns + ',dispute_outcome');
  if (owed.error && missing(owed.error)) owed = await refundQueue(columns);
  const refunds = must(owed, 'Refund queue') as unknown as OrderRow[];
  for (const order of refunds) {
    // While the bank is deciding a dispute the provider refuses any refund: wait for the decision.
    if (order.dispute_outcome === 'open') continue;
    try {
      const ref = await payments.refund(order);
      must(
        await admin.rpc('order_system', { p_action: 'refunded', p_order: order.id, p_ref: ref, p_event: null }),
        'Refund record',
      );
      result.refunded++;
    } catch (error) {
      result.failed++;
      reportError('Refund failed for order', error, { order: order.id });
    }
  }
  const releaseQueue = (select: string) =>
    admin.from('orders').select(select).eq('funds', 'release_due').order('updated_at').limit(50);
  // The partial refund columns arrive with a later migration; until then there are none.
  const partials = ',reversal_ref,partial_item_pence,partial_refund_pence,partial_refund_ref';
  // Nor are there labels bought by Relofted until their migration: the seller of such an order is not paid the postage.
  let queued = await releaseQueue(columns + partials + ',label_parcel');
  if (queued.error && missing(queued.error)) queued = await releaseQueue(columns + partials);
  if (queued.error && missing(queued.error)) queued = await releaseQueue(columns);
  const releases = must(queued, 'Release queue') as unknown as OrderRow[];
  // A partial refund the buyer accepted goes back to them first, whether or not the seller can be
  // paid yet. The seller is only paid once it has been made.
  for (const order of releases) {
    if (!order.partial_refund_pence || order.partial_refund_ref) continue;
    try {
      const ref = await payments.partialRefund(order);
      must(await admin.rpc('order_partial_refunded', { p_order: order.id, p_ref: ref }), 'Partial refund record');
      order.partial_refund_ref = ref;
      result.partially_refunded++;
    } catch (error) {
      result.failed++;
      reportError('Partial refund failed for order', error, { order: order.id });
    }
  }
  if (releases.length) {
    const accounts = must(
      await admin
        .from('seller_accounts')
        .select('seller_id,provider_account,payouts_enabled')
        .in('seller_id', [...new Set(releases.map(order => order.seller_id))]),
      'Payout accounts',
    ) as { seller_id: string; provider_account: string; payouts_enabled: boolean }[];
    const accountBySeller = new Map<string, string>();
    for (const row of accounts) {
      // Money is waiting for this seller: ask the provider directly in case the status webhook was missed.
      if (!row.payouts_enabled) {
        try {
          if (!(await payments.accountReady(row.provider_account))) continue;
          must(
            await admin
              .from('seller_accounts')
              .update({ payouts_enabled: true })
              .eq('provider_account', row.provider_account),
            'Payout account update',
          );
        } catch {
          continue;
        }
      }
      accountBySeller.set(row.seller_id, row.provider_account);
    }
    for (const order of releases) {
      if (order.partial_refund_pence && !order.partial_refund_ref) continue; // retried next run
      const account = accountBySeller.get(order.seller_id);
      if (!account) {
        result.awaiting_payout_setup++;
        continue;
      }
      try {
        // Claim first (rule PAY-08): if another run is paying this order, or it has just been refunded or
        // frozen, it is not paid here.
        if (!(await claimRelease(admin, order.id))) continue;
        const ref = await payments.transfer(order, account);
        must(
          await admin.rpc('order_system', { p_action: 'released', p_order: order.id, p_ref: ref, p_event: null }),
          'Release record',
        );
        result.released++;
      } catch (error) {
        result.failed++;
        reportError('Release failed for order', error, { order: order.id });
        // Only when the provider certainly did not pay. Otherwise the claim stays and the payout is tried again.
        if (definitelyNotPaid(error))
          await unclaimRelease(admin, order.id).catch(failure =>
            reportError('Payout claim could not be given up for order', failure, { order: order.id }),
          );
      }
    }
  }
  return result;
}

export function orderRoutes(
  app: Express,
  authenticate: Authenticate,
  admin: SupabaseClient,
  payments: Payments,
  origin: string,
  sendcloud: Pick<Sendcloud, 'options'> | null = null,
) {
  const empty = z.object({}).strict();
  async function startPayment(order: OrderRow, buyerEmail?: string) {
    const checkout = await payments.createCheckout(order, origin, buyerEmail);
    if (order.checkout_ref !== checkout.id)
      must(await admin.from('orders').update({ checkout_ref: checkout.id }).eq('id', order.id), 'Checkout reference');
    return checkout.url;
  }
  app.get('/api/orders', async (req, res) => {
    const { db, user } = await authenticate(req);
    const list = (columns: string) =>
      db.from('orders').select(columns).order('created_at', { ascending: false }).limit(50);
    // Columns from later migrations; until they are applied, orders load without them.
    const upToPostage = orderColumns + returnColumns + partialColumns + postageColumns;
    let found = await list(upToPostage + labelColumns);
    if (found.error?.code === '42703') found = await list(upToPostage);
    if (found.error?.code === '42703') found = await list(orderColumns + returnColumns + partialColumns);
    if (found.error?.code === '42703') found = await list(orderColumns + returnColumns);
    if (found.error?.code === '42703') found = await list(orderColumns);
    const orders = check(found) as unknown as { id: string }[];
    // Row-level security returns an address only to the buyer, or to the seller while they need to post.
    const addresses = orders.length
      ? check(
          await db
            .from('order_addresses')
            .select('order_id,name,line1,line2,city,postcode')
            .in(
              'order_id',
              orders.map(order => order.id),
            ),
        )
      : [];
    const account = check(
      await db.from('seller_accounts').select('payouts_enabled').eq('seller_id', user.id).maybeSingle(),
    ) as { payouts_enabled: boolean } | null;
    // Reviews arrive with a later migration; until then the feature is simply off.
    const reviewed = await db.from('reviews').select('order_id').eq('reviewer_id', user.id);
    const reviewsEnabled = !reviewed.error;
    // Photos of reported problems arrive with a later migration; until then there are none.
    const photos = orders.length
      ? await db
          .from('order_issue_photos')
          .select('id,order_id,uploader_id')
          .in(
            'order_id',
            orders.map(order => order.id),
          )
          .order('created_at')
      : { data: [], error: null };
    if (photos.error && !missing(photos.error)) check(photos);
    res.json({
      orders,
      addresses,
      issuePhotos: photos.error ? [] : photos.data,
      issuePhotosEnabled: !photos.error,
      payouts: { started: Boolean(account), enabled: Boolean(account?.payouts_enabled) },
      reviewsEnabled,
      reviewed: reviewsEnabled ? reviewed.data!.map(row => row.order_id) : [],
    });
  });
  // The item's main photo for an order. A sold listing is hidden from public browsing, so this
  // checks the caller is the buyer or seller (row-level security) and then reads with the server key.
  app.get('/api/orders/:id/photo', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    const order = check(await db.from('orders').select('listing_id').eq('id', id).maybeSingle()) as {
      listing_id: string;
    } | null;
    if (!order) throw new HttpError(404, 'Order not found.');
    const photo = must(
      await admin
        .from('listing_photos')
        .select('id')
        .eq('listing_id', order.listing_id)
        .eq('ready', true)
        .order('position')
        .limit(1)
        .maybeSingle(),
      'Photo lookup',
    ) as { id: string } | null;
    if (!photo) throw new HttpError(404, 'This item has no photo.');
    const file = await admin.storage.from('listing-photos').download(`${order.listing_id}/${photo.id}.webp`);
    if (file.error) throw new HttpError(404, 'This item has no photo.');
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('image/webp').send(Buffer.from(await file.data.arrayBuffer()));
  });
  // Photos of a reported problem: added by the buyer or seller while the problem is open, kept
  // privately, and shown only to the two of them (and to support, through the support routes).
  const issuePhotoLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many photo uploads. Please wait a minute.' },
  });
  app.post(
    '/api/orders/:id/issue-photos',
    issuePhotoLimit,
    async (req, res, next) => {
      // Checked before the upload is read, so strangers cannot make the server receive files.
      const { db, user } = await authenticate(req);
      const id = z.uuid().parse(req.params.id);
      const order = check(await db.from('orders').select('status').eq('id', id).maybeSingle()) as {
        status: string;
      } | null;
      if (!order) throw new HttpError(404, 'Order not found.');
      if (order.status !== 'disputed')
        throw new HttpError(409, 'Photos can only be added while a problem is open on the order.');
      if (!req.is('application/octet-stream'))
        throw new HttpError(415, 'Send photo bytes as application/octet-stream.');
      res.locals.issue = { id, user: user.id };
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: maxPhotoBytes }),
    async (req, res) => {
      const { id, user } = res.locals.issue as { id: string; user: string };
      let bytes: Buffer;
      try {
        bytes = await normalisePhoto(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      } catch {
        throw new HttpError(400, 'Choose a valid still JPEG, PNG or WebP photo up to 8 MB and 40 megapixels.');
      }
      const photo = check(await admin.rpc('add_issue_photo', { p_order: id, p_user: user })) as string;
      const upload = await admin.storage
        .from('listing-photos')
        .upload(issuePhotoPath(id, photo), bytes, { contentType: 'image/webp', upsert: false });
      const saved = upload.error
        ? upload
        : await admin.from('order_issue_photos').update({ ready: true }).eq('id', photo);
      if (saved.error) {
        // Leave nothing half-made: the row goes now, and a stray file is harmless without it.
        await admin.from('order_issue_photos').delete().eq('id', photo);
        await admin.storage.from('listing-photos').remove([issuePhotoPath(id, photo)]);
        throw new HttpError(503, 'The photo could not be saved. Please try again.');
      }
      res.status(201).json({ photo: { id: photo } });
    },
  );
  app.get('/api/orders/:id/issue-photos/:photo', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    const photo = z.uuid().parse(req.params.photo);
    // Row-level security returns the row only to the order's buyer and seller.
    const found = check(
      await db.from('order_issue_photos').select('id').eq('id', photo).eq('order_id', id).maybeSingle(),
    );
    if (!found) throw new HttpError(404, 'Photo not found.');
    await sendIssuePhoto(admin, id, photo, res);
  });
  // A prepaid return label from the seller, so the buyer does not pay to send the item back.
  app.post(
    '/api/orders/:id/return-label',
    issuePhotoLimit,
    async (req, res, next) => {
      // Checked before the upload is read, so strangers cannot make the server receive files.
      const { db, user } = await authenticate(req);
      const id = z.uuid().parse(req.params.id);
      const order = check(await db.from('orders').select('seller_id,status').eq('id', id).maybeSingle()) as {
        seller_id: string;
        status: string;
      } | null;
      if (!order) throw new HttpError(404, 'Order not found.');
      if (order.seller_id !== user.id) throw new HttpError(403, 'Only the seller can add a return label.');
      if (order.status !== 'disputed') throw new HttpError(409, 'This order has no open problem.');
      if (!req.is('application/octet-stream'))
        throw new HttpError(415, 'Send the label bytes as application/octet-stream.');
      res.locals.label = { id, user: user.id };
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: maxLabelBytes }),
    async (req, res) => {
      const { id, user } = res.locals.label as { id: string; user: string };
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const type = bytes.length ? labelType(bytes) : null;
      if (!type) throw new HttpError(400, 'Choose the return label as a PDF, PNG or JPEG file up to 2 MB.');
      const saved = await admin.rpc('attach_return_label', {
        p_order: id,
        p_user: user,
        p_type: type,
        p_bytes: '\\x' + bytes.toString('hex'),
      });
      if (saved.error && missing(saved.error)) throw new HttpError(503, 'Return labels are not available yet.');
      res.status(201).json({ order: check(saved) });
    },
  );
  app.get('/api/orders/:id/return-label', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    // Row-level security returns the order only to its buyer and seller.
    const order = check(await db.from('orders').select('id').eq('id', id).maybeSingle());
    if (!order) throw new HttpError(404, 'Order not found.');
    const found = await admin.from('order_return_labels').select('content_type,bytes').eq('order_id', id).maybeSingle();
    if (found.error && !missing(found.error)) throw new HttpError(503, 'The label could not be loaded.');
    const label = found.data as { content_type: string; bytes: string } | null;
    if (!label) throw new HttpError(404, 'There is no return label for this order.');
    res.set('Cache-Control', 'private, no-store');
    res.set(
      'Content-Disposition',
      `attachment; filename="relofted-return-label.${labelExtension[label.content_type]}"`,
    );
    res.type(label.content_type).send(Buffer.from(label.bytes.replace(/^\\x/, ''), 'hex'));
  });
  app.post('/api/orders/quote', async (req, res) => {
    const { db } = await authenticate(req);
    const { listing_id } = z.object({ listing_id: z.uuid() }).strict().parse(req.body);
    res.json({ quote: check(await db.rpc('order_action', { p_action: 'quote', p_listing: listing_id })) });
  });
  // The postage services a buyer can choose for a listing, with prices (plan task 9). Null when
  // postage labels are not switched on or prices cannot be had: postage is then the fixed charge.
  app.post('/api/orders/postage', async (req, res) => {
    await authenticate(req);
    const { listing_id } = z.object({ listing_id: z.uuid() }).strict().parse(req.body);
    res.json({ options: await postageOptions(admin, sendcloud, listing_id) });
  });
  app.post('/api/orders', async (req, res) => {
    const { db, user } = await authenticate(req);
    const { listing_id, request_id, protection_start, postage_option, postage_pence } = z
      .object({
        listing_id: z.uuid(),
        request_id: z.uuid(),
        protection_start: z.boolean().optional(),
        // The postage service the buyer chose and the price they were shown for it (rule FEE-08).
        postage_option: z.string().min(1).max(200).optional(),
        postage_pence: z.number().int().positive().optional(),
      })
      .strict()
      .parse(req.body);
    // The buyer protection fee pays for a service from Relofted, which the buyer asks to start at once
    // (Consumer Contracts Regulations). The request is required and its time kept on the order.
    if (protection_start !== true)
      throw new HttpError(400, 'Confirm that you want buyer protection to start when you pay.');
    // Worked out before reserving, while the listing is still on sale. A request repeated after the
    // item was reserved finds nothing to choose, and the order made the first time is returned as it is.
    const options = await postageOptions(admin, sendcloud, listing_id);
    const retried = options
      ? null
      : (await db.from('orders').select('id').eq('buyer_id', user.id).eq('request_id', request_id).maybeSingle()).data;
    if (!options && !retried && postage_option !== undefined) {
      // The buyer was shown services and now there are none. The usual reason is that someone else
      // has just bought the item: say that, not that prices could not be loaded.
      const item = await admin.from('listings').select('status').eq('id', listing_id).maybeSingle();
      if ((item.data as { status: string } | null)?.status !== 'active')
        throw new HttpError(409, 'This item is already reserved or sold.');
    }
    const postage = retried ? null : chosenPostage(options, postage_option, postage_pence);
    let order = check(
      await db.rpc('order_action', { p_action: 'reserve', p_listing: listing_id, p_request: request_id }),
    ) as OrderRow;
    if (postage && order.status === 'awaiting_payment') {
      // The server's own key records the service and its price; a member cannot set their own.
      const priced = await admin.rpc('order_set_postage', {
        p_order: order.id,
        p_code: postage.code,
        p_name: postage.name,
        p_pence: postage.pence,
      });
      if (priced.error) {
        reportError('Postage could not be recorded for order', undefined, {
          order: order.id,
          code: String(priced.error.code),
        });
        await db.rpc('order_action', { p_action: 'cancel', p_order: order.id });
        throw new HttpError(
          503,
          'Postage could not be added to your order. You have not been charged; please try again.',
        );
      }
      order = priced.data as OrderRow;
    } else if (postage_option !== undefined && order.status === 'awaiting_payment' && !order.postage_code) {
      // An earlier try reserved the item but stopped before the choice was recorded. Going on would
      // charge the fixed amount, not the price the buyer was shown: start again instead.
      await db.rpc('order_action', { p_action: 'cancel', p_order: order.id });
      throw new HttpError(503, 'Your checkout was interrupted. You have not been charged; please try again.');
    }
    const noted = await admin
      .from('orders')
      .update({ protection_requested_at: new Date().toISOString() })
      .eq('id', order.id)
      .is('protection_requested_at', null);
    if (noted.error && !missing(noted.error))
      reportError('Protection request time not saved for order', undefined, { order: order.id });
    // A repeated request for an order that has moved on returns it without a new payment page.
    if (order.status !== 'awaiting_payment') {
      res.json({ order });
      return;
    }
    let url: string;
    try {
      url = await startPayment(order, user.email);
    } catch (error) {
      reportError('Checkout could not be started for order', error, { order: order.id });
      await db.rpc('order_action', { p_action: 'cancel', p_order: order.id });
      throw new HttpError(503, 'Payment could not be started. You have not been charged; please try again.');
    }
    res.status(201).json({ order, checkout_url: url });
  });
  app.post('/api/orders/:id/pay', async (req, res) => {
    const { db, user } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    empty.parse(req.body);
    const order = check(
      await db.from('orders').select('*').eq('id', id).eq('buyer_id', user.id).maybeSingle(),
    ) as OrderRow | null;
    if (!order) throw new HttpError(404, 'Order not found.');
    if (order.status !== 'awaiting_payment' || Date.parse(order.expires_at) <= Date.now())
      throw new HttpError(409, 'This checkout has expired. Start again from the listing.');
    res.json({ checkout_url: await startPayment(order, user.email) });
  });
  app.post('/api/orders/:id/review', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    const { rating, comment } = z
      .object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(500).default('') })
      .strict()
      .parse(req.body);
    const made = await db.rpc('leave_review', { p_order: id, p_rating: rating, p_comment: comment });
    if (made.error && ['PGRST202', '42883'].includes(made.error.code || ''))
      throw new HttpError(503, 'Reviews are not available yet.');
    check(made);
    res.status(201).json({ ok: true });
  });
  app.post('/api/orders/:id/:action', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    const action = z
      .enum(['cancel', 'dispatch', 'confirm_delivery', 'accept', 'report_issue', ...returnActions])
      .parse(req.params.action);
    const { text } = z
      .object({ text: z.string().trim().max(2000).optional() })
      .strict()
      .parse(req.body);
    const settling = returnActions.includes(action);
    // Posted with the label Relofted bought: its tracking number is used unless the seller gives another.
    const note = text || (action === 'dispatch' ? await labelTracking(admin, id) : null);
    const done = await db.rpc(settling ? 'order_return' : 'order_action', {
      p_action: action,
      p_order: id,
      p_text: note ?? text ?? null,
    });
    if (settling && done.error && ['PGRST202', '42883'].includes(done.error.code || ''))
      throw new HttpError(503, 'Returns are not available yet.');
    const order = check(done) as OrderRow;
    if (action === 'cancel' && order.checkout_ref) {
      // Best effort. If the buyer still pays, the late-payment rules revive or refund the order.
      try {
        await payments.expireCheckout(order.checkout_ref);
      } catch {
        /* already closed */
      }
    }
    res.json({ order });
  });
  app.post('/api/payouts/onboard', async (req, res) => {
    const { user } = await authenticate(req);
    empty.parse(req.body);
    const find = async () =>
      must(
        await admin.from('seller_accounts').select('provider_account').eq('seller_id', user.id).maybeSingle(),
        'Payout account lookup',
      ) as { provider_account: string } | null;
    let account = (await find())?.provider_account;
    if (!account) {
      account = await payments.createSellerAccount(user.id, user.email);
      const saved = await admin.from('seller_accounts').insert({ seller_id: user.id, provider_account: account });
      if (saved.error && saved.error.code !== '23505') throw new Error('Payout account could not be saved');
    }
    res.json({ url: await payments.onboardingLink(account, origin) });
  });
}
