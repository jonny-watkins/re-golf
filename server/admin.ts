import type { Express, Request } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { reportError } from './error-monitor.js';
import { missing, must, type Result } from './db.js';
import { disputeRefusal } from './card-dispute.js';
import { sendIssuePhoto } from './orders.js';

type Authenticate = (req: Request) => Promise<{ db: SupabaseClient; user: User }>;

/**
 * Support tools. Administrators are named in ADMIN_EMAILS on the server; every route
 * re-checks the signed-in, email-confirmed account against that list and then acts
 * with the server-only database key. Non-administrators get the same 404 as a
 * missing route, so the screen's existence is not advertised.
 */
export function adminRoutes(
  app: Express,
  authenticate: Authenticate,
  admin: SupabaseClient,
  adminEmails: string[],
  settle?: () => Promise<unknown>,
) {
  const isAdmin = (user: User) => Boolean(user.email && adminEmails.includes(user.email.toLowerCase()));
  async function adminOnly(req: Request) {
    const { user } = await authenticate(req);
    if (!isAdmin(user)) throw new HttpError(404, 'API route not found.');
    return user;
  }
  async function record(user: User, action: string, target: string, note?: string) {
    console.log('Admin action:', JSON.stringify({ admin: user.id, action, target }));
    const saved = await admin.from('admin_actions').insert({ admin_id: user.id, action, target, note: note || null });
    if (saved.error && !missing(saved.error))
      reportError('Admin action could not be recorded', undefined, { code: String(saved.error.code) });
  }
  const note = z.object({ note: z.string().trim().min(3).max(1000) }).strict();

  app.get('/api/me/role', async (req, res) => {
    const { user } = await authenticate(req);
    res.json({ admin: isAdmin(user) });
  });

  app.get('/api/admin/overview', async (req, res) => {
    await adminOnly(req);
    const columns =
      'id,title,buyer_id,seller_id,total_pence,item_pence,delivery_pence,status,funds,issue,tracking,created_at,updated_at,release_at,dispatch_by';
    const list = (select: string) =>
      admin.from('orders').select(select).order('updated_at', { ascending: false }).limit(100);
    // The return columns arrive with a later migration; until then orders load without them.
    const returns = ',return_by,return_tracking,return_posted_at,return_escalated_at';
    let found = await list(columns + returns + ',dispute_outcome');
    if (found.error?.code === '42703') found = await list(columns + returns);
    if (found.error?.code === '42703') found = await list(columns);
    const orders = must(found, 'Orders') as unknown as { buyer_id: string; seller_id: string }[];
    const reports = must(
      await admin
        .from('conversation_reports')
        .select('id,conversation_id,reporter_id,reason,details,status,created_at')
        .neq('status', 'resolved')
        .order('created_at')
        .limit(100),
      'Reports',
    ) as { reporter_id: string }[];
    // Listing reports arrive with a later migration; none until then.
    const listed = await admin
      .from('listing_reports')
      .select(
        'id,listing_id,reporter_id,reason,details,status,created_at,listing:listings(name,brand,status,seller_id)',
      )
      .neq('status', 'resolved')
      .order('created_at')
      .limit(100);
    if (listed.error && !missing(listed.error)) throw new Error('Listing reports failed');
    const listingReports = (listed.error ? [] : listed.data) as unknown as {
      reporter_id: string;
      listing: { seller_id: string } | null;
    }[];
    const ids = [
      ...new Set([
        ...orders.flatMap(order => [order.buyer_id, order.seller_id]),
        ...reports.map(report => report.reporter_id),
        ...listingReports.flatMap(report => [
          report.reporter_id,
          ...(report.listing ? [report.listing.seller_id] : []),
        ]),
      ]),
    ];
    // suspended_at arrives with a later migration; fall back to names only until then.
    let profiles: unknown[] = [];
    if (ids.length) {
      const full = await admin.from('profiles').select('id,display_name,suspended_at,deleted_at').in('id', ids);
      profiles = full.error
        ? must(await admin.from('profiles').select('id,display_name').in('id', ids), 'Profiles') || []
        : full.data;
    }
    const settings = await admin.rpc('marketplace_settings');
    if (settings.error && !missing(settings.error)) throw new Error('Settings failed');
    res.json({
      orders,
      reports,
      listingReports: listed.error ? null : listingReports,
      profiles,
      settings: settings.error ? null : settings.data,
    });
  });

  app.get('/api/admin/orders/:id', async (req, res) => {
    await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const order = must(await admin.from('orders').select('*').eq('id', id).maybeSingle(), 'Order') as Record<
      string,
      any
    > | null;
    if (!order) throw new HttpError(404, 'Order not found.');
    const events = must(
      await admin
        .from('order_events')
        .select('action,actor_id,status,funds,note,created_at')
        .eq('order_id', id)
        .order('id'),
      'Order history',
    );
    const address = must(
      await admin.from('order_addresses').select('name,line1,line2,city,postcode').eq('order_id', id).maybeSingle(),
      'Address',
    );
    // The buyer and seller's conversation about this listing is the main evidence in a dispute.
    const thread = must(
      await admin
        .from('conversations')
        .select('id')
        .eq('listing_id', order.listing_id)
        .eq('buyer_id', order.buyer_id)
        .maybeSingle(),
      'Conversation',
    ) as { id: string } | null;
    const messages = thread
      ? (must(
          await admin
            .from('messages')
            .select('sender_id,body,created_at')
            .eq('conversation_id', thread.id)
            .order('id', { ascending: false })
            .limit(50),
          'Messages',
        ) as unknown[])
      : [];
    // Photos the buyer or seller added to the reported problem (none until that migration is applied).
    const photos = await admin
      .from('order_issue_photos')
      .select('id,uploader_id,created_at')
      .eq('order_id', id)
      .eq('ready', true)
      .order('created_at');
    res.json({ order, events, address, messages: messages.reverse(), issuePhotos: photos.data || [] });
  });
  app.get('/api/admin/orders/:id/issue-photos/:photo', async (req, res) => {
    await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const photo = z.uuid().parse(req.params.photo);
    const found = must(
      await admin.from('order_issue_photos').select('id').eq('id', photo).eq('order_id', id).maybeSingle(),
      'Problem photo',
    );
    if (!found) throw new HttpError(404, 'Photo not found.');
    await sendIssuePhoto(admin, id, photo, res);
  });

  app.post('/api/admin/orders/:id/resolve', async (req, res) => {
    const user = await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const input = note
      .extend({ decision: z.enum(['release', 'refund']) })
      .strict()
      .parse(req.body);
    const order = must(await admin.from('orders').select('id,status,funds').eq('id', id).maybeSingle(), 'Order') as {
      status: string;
      funds: string;
    } | null;
    if (!order) throw new HttpError(404, 'Order not found.');
    const reference = 'support';
    let result: Result<unknown>;
    if (order.funds === 'held' && (input.decision === 'refund' || order.status === 'disputed')) {
      result = await admin.rpc('order_system', {
        p_action: input.decision === 'release' ? 'resolve_release' : 'resolve_refund',
        p_order: id,
        p_ref: reference,
        p_event: null,
      });
    } else if (order.funds === 'reversed') {
      // A card dispute the bank decided for Relofted, after the seller's payout was taken back (rule PAY-09).
      // The database refuses unless that is so.
      result = await admin.rpc('order_dispute', {
        p_action: input.decision,
        p_order: id,
        p_ref: reference,
        p_event: null,
      });
    } else if (input.decision === 'refund' && order.funds === 'released') {
      // Rule PAY-10: the buyer's time to report a problem has passed and the seller has the money.
      throw new HttpError(
        409,
        'The seller has been paid for this order, so the sale is final and it cannot be refunded.',
      );
    } else if (input.decision === 'refund' && order.funds === 'release_due') {
      // The seller is about to be paid: stop the payout first. The database refuses if it has just left.
      result = await admin.rpc('order_clawback', { p_action: 'start', p_order: id, p_ref: reference, p_refund: true });
      if (missing(result.error))
        throw new HttpError(
          409,
          'Stopping a payout needs the latest database update. Apply the pending migration first.',
        );
      if (!result.error)
        result = await admin.rpc('order_system', {
          p_action: 'resolve_refund',
          p_order: id,
          p_ref: reference,
          p_event: null,
        });
    } else {
      throw new HttpError(
        409,
        `This order cannot be ${input.decision === 'release' ? 'released' : 'refunded'} in its current state (${order.status}, ${order.funds}).`,
      );
    }
    if (result.error)
      throw new HttpError(
        result.error.code === '23514' ? 409 : 503,
        result.error.code === '23514'
          ? disputeRefusal(result.error) || 'The order changed while you were deciding. Refresh and try again.'
          : 'The decision could not be saved. Please try again.',
      );
    await record(user, `order_${input.decision}`, id, input.note);
    // Move the money now rather than at the next scheduled run; failures are retried there.
    if (settle) await settle().catch(error => reportError('Settlement after support decision failed', error));
    res.json({ order: must(await admin.from('orders').select('id,status,funds').eq('id', id).single(), 'Order') });
  });

  app.post('/api/admin/reports/:id', async (req, res) => {
    const user = await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const input = note
      .extend({ status: z.enum(['reviewed', 'resolved']) })
      .strict()
      .parse(req.body);
    const updated = must(
      await admin.from('conversation_reports').update({ status: input.status }).eq('id', id).select('id'),
      'Report',
    ) as unknown[];
    if (!updated.length) throw new HttpError(404, 'Report not found.');
    await record(user, `report_${input.status}`, id, input.note);
    res.json({ ok: true });
  });

  app.post('/api/admin/listing-reports/:id', async (req, res) => {
    const user = await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const input = note
      .extend({ status: z.enum(['reviewed', 'resolved']) })
      .strict()
      .parse(req.body);
    const updated = must(
      await admin.from('listing_reports').update({ status: input.status }).eq('id', id).select('id'),
      'Listing report',
    ) as unknown[];
    if (!updated.length) throw new HttpError(404, 'Report not found.');
    await record(user, `listing_report_${input.status}`, id, input.note);
    res.json({ ok: true });
  });
  app.post('/api/admin/listings/:id/takedown', async (req, res) => {
    const user = await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const input = note.parse(req.body);
    // Only listings on sale: one that is reserved or sold belongs to an order and is handled there.
    const updated = must(
      await admin.from('listings').update({ status: 'archived' }).eq('id', id).eq('status', 'active').select('id'),
      'Listing',
    ) as unknown[];
    if (!updated.length) throw new HttpError(404, 'No listing on sale with that ID.');
    await record(user, 'listing_takedown', id, input.note);
    res.json({ ok: true });
  });

  app.post('/api/admin/users/:id/suspend', async (req, res) => {
    const user = await adminOnly(req);
    const id = z.uuid().parse(req.params.id);
    const input = note.extend({ suspended: z.boolean() }).strict().parse(req.body);
    if (id === user.id) throw new HttpError(409, 'You cannot suspend your own account.');
    const updated = await admin
      .from('profiles')
      .update({ suspended_at: input.suspended ? new Date().toISOString() : null })
      .eq('id', id)
      .select('id');
    if (missing(updated.error) || updated.error?.code === 'PGRST204')
      throw new HttpError(409, 'Suspension needs the latest database update. Apply the pending migration first.');
    if (!(must(updated, 'Suspension') || []).length) throw new HttpError(404, 'Member not found.');
    // Their listings come off sale. Orders already under way continue so no buyer is stranded.
    if (input.suspended)
      must(
        await admin
          .from('listings')
          .update({ status: 'archived' })
          .eq('seller_id', id)
          .eq('status', 'active')
          .select('id'),
        'Listings',
      );
    await record(user, input.suspended ? 'user_suspended' : 'user_restored', id, input.note);
    res.json({ ok: true });
  });

  app.post('/api/admin/checkout', async (req, res) => {
    const user = await adminOnly(req);
    const input = note.extend({ enabled: z.boolean() }).strict().parse(req.body);
    const result = await admin.rpc('set_checkout_enabled', { p_enabled: input.enabled });
    if (missing(result.error))
      throw new HttpError(
        409,
        'The checkout switch needs the latest database update. Apply the pending migration first.',
      );
    await record(user, input.enabled ? 'checkout_on' : 'checkout_off', 'settings', input.note);
    res.json({ settings: must(result, 'Checkout switch') });
  });
}
