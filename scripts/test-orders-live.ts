// Hosted acceptance for orders and held payments. Runs against the Render preview with
// Stripe TEST keys and disposable accounts, and removes everything it created.
// Stripe's hosted payment page cannot be driven from a script, so "the buyer paid" is
// delivered as a correctly signed webhook built from the real checkout session plus a
// real test-card payment. A manual browser purchase covers the genuine Stripe event.
//   npx tsx scripts/test-orders-live.ts
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { assertDevelopmentOnly } from './dev-guard.js';
import { settleOrders } from '../server/orders.js';
import { sendcloudClient } from '../server/sendcloud.js';
import { parcelProgress } from '../server/parcel-tracking.js';
import { stripePayments } from '../server/payments.js';
import { createApp } from '../server/app.js';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const env = dotenv.parse(readFileSync('.env'));
const config = readConfig(env as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
const base = 'https://re-golf-development.onrender.com';
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const cookie = { Cookie: 'relofted_preview=' + createHash('sha256').update(previewPassword).digest('hex') };
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const stripe = new Stripe(config.stripeSecretKey);
const payments = stripePayments(config.stripeSecretKey, config.stripeWebhookSecret, config.stripeConnectWebhookSecret);

type User = { id: string; token: string; email: string };
let local: Server | undefined;
const users: User[] = [];
const listings: string[] = [];
let passed = 0;
async function check(name: string, run: () => Promise<void>) {
  try {
    await run();
    passed++;
    console.log('PASS', name);
  } catch (error) {
    console.log(
      'FAIL',
      name,
      '\n    ',
      error instanceof Error ? error.message.split('\n').slice(0, 6).join('\n     ') : error,
    );
    throw error;
  }
}
async function api(user: User | null, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...cookie,
      ...(user ? { Authorization: 'Bearer ' + user.token } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}
async function newListing(seller: User, price = 1000) {
  const made = await api(seller, '/api/listings', {
    private_seller: true,
    genuine_undamaged: true,
    name: 'TEST ORDER do not buy',
    brand: 'Automated',
    category: 'Putters',
    condition: 'Good',
    price_pence: price,
    location: 'Test',
  });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  listings.push(made.data.listing.id);
  return made.data.listing.id as string;
}
const dbOrder = async (id: string) => (await admin.from('orders').select('*').eq('id', id).single()).data!;
const listingStatus = async (id: string) =>
  (await admin.from('listings').select('status').eq('id', id).single()).data!.status;
/** Takes a real test-card payment and tells the preview about it the way Stripe would. */
async function pay(order: { id: string; total_pence: number }, eventId = 'evt_test_' + randomUUID()) {
  const row = await dbOrder(order.id);
  const session = await stripe.checkout.sessions.retrieve(row.checkout_ref);
  const intent = await stripe.paymentIntents.create({
    amount: order.total_pence,
    currency: 'gbp',
    payment_method: 'pm_card_visa',
    confirm: true,
    automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    transfer_group: order.id,
    metadata: { order_id: order.id },
  });
  const payload = JSON.stringify({
    id: eventId,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        ...session,
        status: 'complete',
        payment_status: 'paid',
        payment_intent: intent.id,
        collected_information: {
          shipping_details: {
            name: 'Test Buyer',
            address: {
              line1: '1 Test Fairway',
              line2: null,
              city: 'Leeds',
              state: null,
              postal_code: 'LS1 1AA',
              country: 'GB',
            },
          },
        },
      },
    },
  });
  const send = () =>
    fetch(base + '/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: config.stripeWebhookSecret }),
      },
      body: payload,
    });
  const response = await send();
  assert.equal(response.status, 200);
  return { intent: intent.id, resend: send };
}
async function until(done: () => Promise<boolean>, tries = 20) {
  for (let i = 0; i < tries; i++) {
    if (await done()) return;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Timed out waiting');
}
async function reserve(buyer: User, listing: string) {
  const made = await api(buyer, '/api/orders', {
    listing_id: listing,
    request_id: randomUUID(),
    protection_start: true,
  });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  return made.data.order as { id: string; total_pence: number };
}

// Migration 20261118130000 adds a minimum fee and the rule that a seller must finish payout setup
// before their items can be bought. These checks sell from accounts without payouts, so the rule is
// switched off for the run (and tested on its own), then switched back on at the end.
let payoutRule = false,
  minFee = 0;

try {
  {
    const rule = await admin.rpc('set_require_payouts', { p_required: false });
    payoutRule = !rule.error;
    minFee = payoutRule ? Number(rule.data.fee_min_pence) : 0;
    if (!payoutRule) console.log('NOTE minimum fee and payout rule not in this database yet');
  }
  for (let i = 0; i < 5; i++) {
    const email = `orders-test-${randomUUID()}@example.com`,
      password = randomUUID() + 'Aa1!';
    const made = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: 'Order test ' + i },
    });
    assert.ok(!made.error, made.error?.message);
    const login = await createClient(config.supabaseUrl, config.publishableKey, options).auth.signInWithPassword({
      email,
      password,
    });
    assert.ok(!login.error, login.error?.message);
    users.push({ id: made.data.user!.id, token: login.data.session!.access_token, email });
  }
  const [seller, alice, bob, boss, carol] = users;
  let listing = await newListing(seller);
  let order: { id: string; total_pence: number };

  await check(
    'quote shows item + fee (£0.70 + 5%, with a minimum) + delivery; seller and anonymous cannot buy',
    async () => {
      const fee = Math.max(minFee, 120);
      const quote = await api(alice, '/api/orders/quote', { listing_id: listing });
      assert.deepEqual(
        [
          quote.status,
          quote.data.quote?.item_pence,
          quote.data.quote?.fee_pence,
          quote.data.quote?.delivery_pence,
          quote.data.quote?.total_pence,
        ],
        [200, 1000, fee, 595, 1595 + fee],
        JSON.stringify(quote.data),
      );
      assert.equal((await api(seller, '/api/orders/quote', { listing_id: listing })).status, 403);
      assert.equal((await api(null, '/api/orders/quote', { listing_id: listing })).status, 401);
    },
  );

  if (payoutRule)
    await check('an item cannot be bought until its seller has finished payout setup', async () => {
      await admin.rpc('set_require_payouts', { p_required: true });
      try {
        const quote = await api(alice, '/api/orders/quote', { listing_id: listing });
        assert.deepEqual(
          [quote.status, /setting up payments/.test(quote.data.error)],
          [409, true],
          JSON.stringify(quote.data),
        );
        const made = await api(alice, '/api/orders', {
          listing_id: listing,
          request_id: randomUUID(),
          protection_start: true,
        });
        assert.equal(made.status, 409, JSON.stringify(made.data));
      } finally {
        await admin.rpc('set_require_payouts', { p_required: false });
      }
    });

  await check('browse filters: condition and maximum price; search finds brand words', async () => {
    const found = async (query: string) =>
      (await api(null, '/api/listings?' + query)).data.listings.some((item: any) => item.id === listing);
    assert.equal(await found('q=TEST%20ORDER&condition=Good&max_price=10'), true);
    assert.equal(await found('q=TEST%20ORDER&max_price=9'), false);
    assert.equal(await found('q=TEST%20ORDER&condition=New'), false);
    assert.equal(await found('q=Automated%20buy'), true, 'words can match brand and name separately');
    assert.equal((await api(null, '/api/listings?condition=Mint')).status, 400);
  });

  await check('two simultaneous buyers: exactly one gets the item and a Stripe checkout', async () => {
    const [a, b] = await Promise.all(
      [alice, bob].map(buyer =>
        api(buyer, '/api/orders', { listing_id: listing, request_id: randomUUID(), protection_start: true }),
      ),
    );
    assert.deepEqual([a.status, b.status].sort(), [201, 409], JSON.stringify([a.data, b.data]));
    const winner = a.status === 201 ? a : b;
    assert.match(winner.data.checkout_url, /^https:\/\/checkout\.stripe\.com\//);
    order = winner.data.order;
    assert.equal(await listingStatus(listing), 'reserved');
    const visible = await api(null, '/api/listings?q=TEST%20ORDER');
    assert.ok(
      !visible.data.listings.some((item: any) => item.id === listing),
      'reserved listing must leave public browsing',
    );
    const session = await stripe.checkout.sessions.retrieve((await dbOrder(order.id)).checkout_ref);
    assert.deepEqual(
      [session.amount_total, session.currency, session.status],
      [1595 + Math.max(minFee, 120), 'gbp', 'open'],
    );
  });

  await check('orders are private to their buyer and seller; seller cannot change a reserved listing', async () => {
    const buyer = (await dbOrder(order.id)).buyer_id === alice.id ? alice : bob,
      loser = buyer === alice ? bob : alice;
    assert.equal((await api(buyer, '/api/orders')).data.orders.length, 1);
    assert.equal((await api(seller, '/api/orders')).data.orders.length, 1);
    assert.equal((await api(loser, '/api/orders')).data.orders.length, 0);
    assert.equal((await api(loser, `/api/orders/${order.id}/cancel`, {})).status, 404);
    // Order photo: only the buyer and seller can ask; this test listing has no photo.
    assert.equal((await api(loser, `/api/orders/${order.id}/photo`)).data.error, 'Order not found.');
    assert.equal((await api(buyer, `/api/orders/${order.id}/photo`)).data.error, 'This item has no photo.');
    assert.equal(
      (
        await api(
          seller,
          `/api/listings/${listing}`,
          {
            name: 'Changed',
            brand: 'Automated',
            category: 'Putters',
            condition: 'Good',
            price_pence: 100,
            location: 'Test',
          },
          'PUT',
        )
      ).status,
      404,
    );
    assert.notEqual((await api(seller, `/api/listings/${listing}/archive`, {})).status, 200);
    assert.equal(await listingStatus(listing), 'reserved');
  });

  await check('cancelling before payment frees the item and closes the Stripe checkout', async () => {
    const row = await dbOrder(order.id);
    const buyer = row.buyer_id === alice.id ? alice : bob;
    const cancelled = await api(buyer, `/api/orders/${order.id}/cancel`, {});
    assert.deepEqual(
      [cancelled.status, cancelled.data.order?.status],
      [200, 'cancelled'],
      JSON.stringify(cancelled.data),
    );
    assert.equal(await listingStatus(listing), 'active');
    assert.equal((await stripe.checkout.sessions.retrieve(row.checkout_ref)).status, 'expired');
  });

  await check('signed payment holds the funds; duplicates and forgeries change nothing', async () => {
    order = await reserve(alice, listing);
    const forged = await fetch(base + '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=00' },
      body: '{}',
    });
    assert.equal(forged.status, 400);
    assert.equal((await dbOrder(order.id)).status, 'awaiting_payment');
    const payment = await pay(order);
    assert.equal((await payment.resend()).status, 200);
    const row = await dbOrder(order.id);
    assert.deepEqual([row.status, row.funds, row.payment_ref], ['paid', 'held', payment.intent]);
    assert.equal(await listingStatus(listing), 'sold');
    const events = await admin.from('order_events').select('action').eq('order_id', order.id).order('id');
    assert.deepEqual(
      events.data!.map(event => event.action),
      ['reserve', 'payment_succeeded'],
    );
  });

  await check('seller sees the address only while posting; tracked postage is required', async () => {
    const before = await api(seller, '/api/orders');
    assert.equal(before.data.addresses[0]?.postcode, 'LS1 1AA', JSON.stringify(before.data.addresses));
    assert.equal((await api(bob, '/api/orders')).data.addresses.length, 0);
    assert.equal((await api(seller, `/api/orders/${order.id}/dispatch`, {})).status, 400);
    assert.equal(
      (await api(alice, `/api/orders/${order.id}/dispatch`, { text: 'Royal Mail AB123456789GB' })).status,
      403,
    );
    const posted = await api(seller, `/api/orders/${order.id}/dispatch`, { text: 'Royal Mail AB123456789GB' });
    assert.deepEqual(
      [posted.status, posted.data.order?.status, posted.data.order?.funds],
      [200, 'dispatched', 'held'],
      JSON.stringify(posted.data),
    );
  });

  await check('delivery starts the 48-hour hold; funds stay held; buyer can release early', async () => {
    assert.equal((await api(seller, `/api/orders/${order.id}/confirm_delivery`, {})).status, 403);
    const delivered = await api(alice, `/api/orders/${order.id}/confirm_delivery`, {});
    const hours = (Date.parse(delivered.data.order.release_at) - Date.now()) / 3_600_000;
    assert.ok(
      delivered.data.order.status === 'delivered' &&
        delivered.data.order.funds === 'held' &&
        hours > 47.9 &&
        hours <= 48,
      JSON.stringify(delivered.data),
    );
    const settled = await settleOrders(admin, payments);
    assert.equal(settled.released, 0);
    assert.equal((await dbOrder(order.id)).funds, 'held');
    const accepted = await api(alice, `/api/orders/${order.id}/accept`, {});
    assert.deepEqual([accepted.data.order?.status, accepted.data.order?.funds], ['completed', 'release_due']);
    assert.equal(
      (await api(seller, '/api/orders')).data.addresses.length,
      0,
      'address hidden from seller after completion',
    );
  });

  await check('reviews: each side once, only after completion; seller rating is public', async () => {
    assert.equal((await api(bob, `/api/orders/${order.id}/review`, { rating: 5 })).status, 404);
    assert.equal((await api(alice, `/api/orders/${order.id}/review`, { rating: 9 })).status, 400);
    const made = await api(alice, `/api/orders/${order.id}/review`, {
      rating: 5,
      comment: 'Automated test: exactly as described',
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal((await api(alice, `/api/orders/${order.id}/review`, { rating: 1 })).status, 409);
    assert.equal((await api(seller, `/api/orders/${order.id}/review`, { rating: 4 })).status, 201);
    const rating = await api(null, `/api/sellers/${seller.id}/rating`);
    assert.deepEqual(
      [rating.data.count, rating.data.average, rating.data.recent[0]?.comment],
      [1, 5, 'Automated test: exactly as described'],
    );
    const mine = await api(alice, '/api/orders');
    assert.ok(mine.data.reviewsEnabled && mine.data.reviewed.includes(order.id));
  });

  await check('payout waits for the seller to set up payouts; onboarding link is issued', async () => {
    const settled = await settleOrders(admin, payments);
    assert.ok(settled.awaiting_payout_setup >= 1 && settled.released === 0, JSON.stringify(settled));
    assert.equal((await dbOrder(order.id)).funds, 'release_due');
    const link = await api(seller, '/api/payouts/onboard', {});
    assert.equal(link.status, 200, JSON.stringify(link.data));
    assert.equal(new URL(link.data.url).host, 'connect.stripe.com');
    const state = await api(seller, '/api/orders');
    assert.deepEqual(state.data.payouts, { started: true, enabled: false });
  });

  await check('reported problem freezes the money; support refund returns it in full via Stripe', async () => {
    listing = await newListing(seller, 2000);
    order = await reserve(bob, listing);
    const payment = await pay(order);
    await api(seller, `/api/orders/${order.id}/dispatch`, { text: 'DPD 15501234567890' });
    const reported = await api(bob, `/api/orders/${order.id}/report_issue`, {
      text: 'Automated test: item not as described',
    });
    assert.deepEqual(
      [reported.data.order?.status, reported.data.order?.funds, reported.data.order?.release_at],
      ['disputed', 'held', null],
    );
    assert.equal((await api(bob, `/api/orders/${order.id}/accept`, {})).status, 409);
    const resolved = await admin.rpc('order_system', { p_action: 'resolve_refund', p_order: order.id });
    assert.ok(!resolved.error, resolved.error?.message);
    const settled = await settleOrders(admin, payments);
    assert.ok(settled.refunded >= 1, JSON.stringify(settled));
    const row = await dbOrder(order.id);
    assert.deepEqual([row.status, row.funds], ['cancelled', 'refunded']);
    const refunds = await stripe.refunds.list({ payment_intent: payment.intent });
    assert.deepEqual(
      refunds.data.map(refund => [refund.amount, refund.status]),
      [[order.total_pence, 'succeeded']],
    );
    assert.deepEqual((await settleOrders(admin, payments)).refunded, 0, 'a second run must not refund again');
  });

  await check('seller who never posts: buyer is refunded and the item goes back on sale', async () => {
    listing = await newListing(seller, 1500);
    order = await reserve(alice, listing);
    const payment = await pay(order);
    await admin
      .from('orders')
      .update({ dispatch_by: new Date(Date.now() - 60_000).toISOString() })
      .eq('id', order.id);
    const settled = await settleOrders(admin, payments);
    assert.ok(settled.not_dispatched >= 1 && settled.refunded >= 1, JSON.stringify(settled));
    assert.equal((await dbOrder(order.id)).funds, 'refunded');
    assert.equal(await listingStatus(listing), 'active');
    assert.equal((await stripe.refunds.list({ payment_intent: payment.intent })).data[0]?.amount, order.total_pence);
  });

  await check('payment arriving after the item went to someone else is refunded, not sold twice', async () => {
    const late = await reserve(alice, listing);
    await admin
      .from('orders')
      .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq('id', late.id);
    const winner = await reserve(bob, listing);
    await pay(winner);
    await pay(late);
    const row = await dbOrder(late.id);
    assert.deepEqual([row.status, row.funds], ['expired', 'refund_due']);
    assert.ok((await settleOrders(admin, payments)).refunded >= 1);
    const paid = await admin.from('orders').select('id').eq('listing_id', listing).eq('status', 'paid');
    assert.deepEqual(
      paid.data!.map(found => found.id),
      [winner.id],
    );
  });
  await check(
    'support screen: only named administrators; a refund decision moves the money and is recorded',
    async () => {
      // The preview has no administrators configured, so run this build locally against the same database and Stripe sandbox.
      local = createApp({ ...config, adminEmails: [boss.email], previewPassword: '' }).listen(0, '127.0.0.1');
      await once(local, 'listening');
      const origin = 'http://127.0.0.1:' + (local.address() as AddressInfo).port;
      const support = async (user: User, path: string, body?: unknown) => {
        const response = await fetch(origin + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: (await response.json()) as any };
      };
      listing = await newListing(seller, 1200);
      order = await reserve(alice, listing);
      const payment = await pay(order);
      await api(seller, `/api/orders/${order.id}/dispatch`, { text: 'Evri H0123456789012345' });
      await api(alice, `/api/orders/${order.id}/report_issue`, { text: 'Automated test: wrong club in the box' });
      assert.deepEqual((await support(alice, '/api/me/role')).data, { admin: false });
      assert.equal((await support(alice, '/api/admin/overview')).status, 404);
      assert.equal(
        (
          await support(seller, `/api/admin/orders/${order.id}/resolve`, {
            decision: 'release',
            note: 'I am the seller',
          })
        ).status,
        404,
      );
      assert.deepEqual((await support(boss, '/api/me/role')).data, { admin: true });
      const overview = await support(boss, '/api/admin/overview');
      const listed = overview.data.orders.find((found: any) => found.id === order.id);
      assert.deepEqual(
        [overview.status, listed?.status, listed?.funds, listed?.issue],
        [200, 'disputed', 'held', 'Automated test: wrong club in the box'],
        JSON.stringify(overview.data).slice(0, 300),
      );
      const detail = await support(boss, `/api/admin/orders/${order.id}`);
      assert.deepEqual(
        [detail.data.address?.postcode, detail.data.events.map((event: any) => event.action)],
        ['LS1 1AA', ['reserve', 'payment_succeeded', 'dispatch', 'report_issue']],
      );
      assert.equal(
        (await support(boss, `/api/admin/orders/${order.id}/resolve`, { decision: 'refund', note: 'x' })).status,
        400,
      );
      const decided = await support(boss, `/api/admin/orders/${order.id}/resolve`, {
        decision: 'refund',
        note: 'Automated test: buyer evidence accepted',
      });
      assert.deepEqual(
        [decided.status, decided.data.order?.status, decided.data.order?.funds],
        [200, 'cancelled', 'refunded'],
        JSON.stringify(decided.data),
      );
      assert.deepEqual(
        (await stripe.refunds.list({ payment_intent: payment.intent })).data.map(refund => refund.amount),
        [order.total_pence],
      );
      assert.equal(
        (await support(boss, `/api/admin/orders/${order.id}/resolve`, { decision: 'refund', note: 'second attempt' }))
          .status,
        409,
      );
      const history = (await admin.from('order_events').select('action,note').eq('order_id', order.id).order('id'))
        .data!;
      assert.deepEqual(
        history.slice(-2).map(event => event.action),
        ['resolve_refund', 'refunded'],
      );
      assert.equal(history.at(-2)!.note, 'support', 'order history must not reveal which administrator decided');
      // Listing takedown.
      const bad = await newListing(seller, 900);
      assert.equal((await support(alice, `/api/admin/listings/${bad}/takedown`, { note: 'not allowed' })).status, 404);
      assert.equal(
        (await support(boss, `/api/admin/listings/${bad}/takedown`, { note: 'Automated test: prohibited item' }))
          .status,
        200,
      );
      assert.equal(await listingStatus(bad), 'archived');
      // Checkout switch: off blocks new purchases only; back on restores them.
      const off = await support(boss, '/api/admin/checkout', { enabled: false, note: 'Automated test: pause' });
      assert.deepEqual([off.status, off.data.settings?.checkout_enabled], [200, false], JSON.stringify(off.data));
      try {
        assert.equal((await api(alice, '/api/orders/quote', { listing_id: listing })).status, 503);
      } finally {
        assert.equal(
          (await support(boss, '/api/admin/checkout', { enabled: true, note: 'Automated test: resume' })).data.settings
            ?.checkout_enabled,
          true,
        );
      }

      // After the seller has been paid the sale is final: support cannot refund it (rule PAY-10).
      const sellerAccount = await stripe.v2.core.accounts.create({
        contact_email: seller.email,
        display_name: 'API test seller',
        dashboard: 'none',
        identity: {
          country: 'gb',
          entity_type: 'individual',
          individual: {
            given_name: 'Test',
            surname: 'Seller',
            email: seller.email,
            phone: '+447400123456',
            date_of_birth: { day: 1, month: 1, year: 1901 },
            address: { line1: 'address_full_match', city: 'London', postal_code: 'SW1A 2AA', country: 'gb' },
          },
          attestations: { terms_of_service: { account: { date: new Date().toISOString(), ip: '8.8.8.8' } } },
        },
        configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
        defaults: {
          currency: 'gbp',
          responsibilities: { fees_collector: 'application', losses_collector: 'application' },
        },
      });
      const previous = (
        await admin.from('seller_accounts').select('provider_account').eq('seller_id', seller.id).single()
      ).data!.provider_account;
      await stripe.v2.core.accounts.close(previous, { applied_configurations: ['recipient'] }).catch(() => {});
      await admin
        .from('seller_accounts')
        .update({ provider_account: sellerAccount.id, payouts_enabled: true })
        .eq('seller_id', seller.id);
      const sold = await newListing(seller, 3000);
      order = await reserve(bob, sold);
      const paidOut = await pay(order);
      await api(seller, `/api/orders/${order.id}/dispatch`, { text: 'Parcelforce PF123456789GB' });
      await api(bob, `/api/orders/${order.id}/accept`, {});
      await until(async () => (await settleOrders(admin, payments), (await dbOrder(order.id)).funds === 'released'));
      const transferRef = (await dbOrder(order.id)).transfer_ref;
      assert.equal((await stripe.transfers.retrieve(transferRef)).amount, 3595);
      // Rule PAY-10: once the seller has been paid the sale is final, and support cannot refund it.
      const clawed = await support(boss, `/api/admin/orders/${order.id}/resolve`, {
        decision: 'refund',
        note: 'Automated test: refund after payout',
      });
      assert.deepEqual(
        [clawed.status, clawed.data.error],
        [409, 'The seller has been paid for this order, so the sale is final and it cannot be refunded.'],
        JSON.stringify(clawed.data),
      );
      const kept = await dbOrder(order.id);
      assert.deepEqual([kept.status, kept.funds], ['completed', 'released']);
      const transfer = await stripe.transfers.retrieve(transferRef);
      assert.deepEqual([transfer.amount_reversed, transfer.reversed], [0, false]);
      assert.deepEqual((await stripe.refunds.list({ payment_intent: paidOut.intent })).data, []);
      const trail = (await admin.from('order_events').select('action').eq('order_id', order.id).order('id')).data!.map(
        event => event.action,
      );
      assert.equal(trail.at(-1), 'released');
      const audit = (await admin.from('admin_actions').select('action').eq('admin_id', boss.id).order('id')).data!.map(
        row => row.action,
      );
      assert.deepEqual(audit, ['order_refund', 'listing_takedown', 'checkout_off', 'checkout_on']);
      const pricing = (await api(null, '/api/config')).data.pricing;
      assert.deepEqual(
        pricing && [pricing.feeFixedPence, pricing.feeBps, pricing.deliveryPence, pricing.checkoutOpen],
        [70, 500, 595, true],
        'fee settings reach the browser: ' + JSON.stringify(pricing),
      );
    },
  );
  // The next check needs migration 20261118100000_order_returns.sql.
  if ((await admin.from('orders').select('return_by').limit(1)).error)
    console.log('SKIP returns: apply 20261118100000_order_returns.sql first');
  else
    await check('reported problem settled by a tracked return, a missed return, or the seller refunding', async () => {
      // Runs this build locally against the same database and Stripe sandbox, as the support check does.
      const origin = 'http://127.0.0.1:' + (local!.address() as AddressInfo).port;
      const call = async (user: User, path: string, body?: unknown) => {
        const response = await fetch(origin + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: (await response.json()) as any };
      };
      const problem = async (buyer: User, price: number) => {
        const item = await newListing(seller, price);
        const made = await reserve(buyer, item);
        const payment = await pay(made);
        await api(seller, `/api/orders/${made.id}/dispatch`, { text: 'DPD 15501234567890' });
        await api(buyer, `/api/orders/${made.id}/report_issue`, { text: 'Automated test: return flow' });
        return { ...made, item, intent: payment.intent };
      };
      const address = 'Automated Seller, 1 Test Road, Leeds, LS1 1AA';
      // 1. Tracked return, then the seller confirms it is back: the buyer is refunded through Stripe.
      const first = await problem(bob, 1300);
      assert.equal((await call(bob, `/api/orders/${first.id}/request_return`, { text: address })).status, 403);
      assert.equal((await call(bob, `/api/orders/${first.id}/return_posted`, { text: 'Evri H01' })).status, 409);
      const asked = await call(seller, `/api/orders/${first.id}/request_return`, { text: address });
      assert.deepEqual([asked.status, asked.data.order?.return_address], [200, address], JSON.stringify(asked.data));
      const seen = (await call(bob, '/api/orders')).data.orders.find((found: any) => found.id === first.id);
      assert.deepEqual([seen?.return_address, Boolean(seen?.return_by)], [address, true]);
      assert.equal((await call(alice, `/api/orders/${first.id}/return_posted`, { text: 'Evri H0123456' })).status, 404);
      const posted = await call(bob, `/api/orders/${first.id}/return_posted`, { text: 'Evri H0123456789012345' });
      assert.deepEqual([posted.status, posted.data.order?.funds], [200, 'held']);
      assert.equal((await call(bob, `/api/orders/${first.id}/withdraw`, {})).status, 409);
      const back = await call(seller, `/api/orders/${first.id}/refund`, {});
      assert.deepEqual([back.data.order?.status, back.data.order?.funds], ['cancelled', 'refund_due']);
      assert.ok((await settleOrders(admin, payments)).refunded >= 1);
      const row = await dbOrder(first.id);
      assert.deepEqual([row.funds, row.return_address], ['refunded', null]);
      assert.equal((await stripe.refunds.list({ payment_intent: first.intent })).data[0]?.amount, first.total_pence);
      assert.equal(await listingStatus(first.item), 'archived');
      // 2. The buyer does not post it back in time: the problem closes and the seller is due the money.
      const second = await problem(alice, 1400);
      await call(seller, `/api/orders/${second.id}/request_return`, { text: address });
      await admin
        .from('orders')
        .update({ return_by: new Date(Date.now() - 60_000).toISOString() })
        .eq('id', second.id);
      const swept = await settleOrders(admin, payments);
      assert.ok(swept.return_not_posted >= 1, JSON.stringify(swept));
      const closed = await dbOrder(second.id);
      assert.equal(closed.status, 'completed');
      assert.ok(['release_due', 'released'].includes(closed.funds), closed.funds);
      // 3. Asking support to decide is recorded; the seller can still simply refund.
      const third = await problem(bob, 1250);
      assert.equal((await call(bob, `/api/orders/${third.id}/escalate`, {})).status, 400);
      const raised = await call(bob, `/api/orders/${third.id}/escalate`, { text: 'Automated test: please decide' });
      assert.ok(raised.data.order?.return_escalated_at, JSON.stringify(raised.data));
      assert.equal((await call(seller, `/api/orders/${third.id}/request_return`, { text: address })).status, 409);
      assert.equal((await call(seller, `/api/orders/${third.id}/refund`, {})).data.order?.funds, 'refund_due');
      assert.ok((await settleOrders(admin, payments)).refunded >= 1);
      const queued = (await admin.from('email_outbox').select('template').eq('data->>order_id', first.id)).data || [];
      for (const template of ['return_requested', 'return_posted', 'order_refunding'])
        assert.ok(
          queued.some(email => email.template === template),
          `${template} email queued`,
        );
    });
  // The next check needs the Sendcloud keys in the local settings file and migration
  // 20261226150000_postage_choice.sql. It reads real prices from Sendcloud and makes a real Stripe test
  // payment page. No label is bought.
  if (!config.sendcloud || (await admin.from('orders').select('postage_code').limit(1)).error)
    console.log('SKIP postage choice: needs the Sendcloud keys and 20261226150000_postage_choice.sql');
  else
    await check(
      'the buyer chooses a postage service at its real price, and is charged that (FEE-07, FEE-08)',
      async () => {
        // Runs this build locally against the same database and Stripe sandbox, as the support check does:
        // the test site has no Sendcloud keys until labels are built.
        const origin = 'http://127.0.0.1:' + (local!.address() as AddressInfo).port;
        const call = async (user: User, path: string, body: unknown, method = 'POST') => {
          const response = await fetch(origin + path, {
            method,
            headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          return { status: response.status, data: (await response.json()) as any };
        };
        const item = await newListing(seller, 2000);
        const buying = { listing_id: item, protection_start: true };
        // Until the seller has saved a sending address there is nothing to price: the fixed charge applies.
        assert.equal((await call(bob, '/api/orders/postage', { listing_id: item })).data.options, null);
        const address = { name: 'Test Seller', line1: '1 Test Fairway', city: 'Leeds', postcode: 'LS1 4AP' };
        assert.equal((await call(seller, '/api/me/sending-address', address, 'PUT')).status, 200);
        try {
          const offered = (await call(bob, '/api/orders/postage', { listing_id: item })).data.options as {
            code: string;
            name: string;
            pence: number;
          }[];
          assert.ok(Array.isArray(offered) && offered.length >= 1 && offered.length <= 3, JSON.stringify(offered));
          assert.ok(
            offered.every(
              (option, index) => option.pence > 0 && (index === 0 || option.pence >= offered[index - 1].pence),
            ),
            'priced, cheapest first: ' + JSON.stringify(offered),
          );
          console.log(
            '   Sendcloud offers for one club: ' +
              offered.map(o => `${o.name} £${(o.pence / 100).toFixed(2)}`).join(', '),
          );
          const choice = offered[0];
          // No choice, or a price the buyer was not shown: refused, and nothing is reserved.
          assert.equal((await call(bob, '/api/orders', { ...buying, request_id: randomUUID() })).status, 409);
          assert.equal(
            (
              await call(bob, '/api/orders', {
                ...buying,
                request_id: randomUUID(),
                postage_option: choice.code,
                postage_pence: choice.pence + 1,
              })
            ).status,
            409,
          );
          const made = await call(bob, '/api/orders', {
            ...buying,
            request_id: randomUUID(),
            postage_option: choice.code,
            postage_pence: choice.pence,
          });
          assert.equal(made.status, 201, JSON.stringify(made.data));
          const row = await dbOrder(made.data.order.id);
          assert.deepEqual(
            [row.delivery_pence, row.postage_code, row.postage_name, row.total_pence],
            [choice.pence, choice.code, choice.name, 2000 + row.fee_pence + choice.pence],
          );
          // Stripe's payment page asks for exactly that total.
          const session = await stripe.checkout.sessions.retrieve(row.checkout_ref);
          assert.equal(session.amount_total, row.total_pence);
          assert.equal((await call(bob, `/api/orders/${row.id}/cancel`, {})).status, 200);
        } finally {
          await admin.from('seller_addresses').delete().eq('seller_id', seller.id);
        }
      },
    );
  // The postage label. Needs the Sendcloud keys in the local settings file and migration
  // 20261226160000_postage_labels.sql. Only Sendcloud's free test label is ever made: it costs nothing
  // and goes nowhere.
  if (!config.sendcloud || (await admin.from('orders').select('label_parcel').limit(1)).error)
    console.log('SKIP postage label: needs the Sendcloud keys and 20261226160000_postage_labels.sql');
  else
    await check(
      'Relofted buys the label, the seller prints it and posts, and is paid the item price only (ORD-17, ORD-18, ORD-19, FEE-09)',
      async () => {
        assert.equal(config.sendcloud!.testLabels, true, 'this check must never buy a real label');
        const sendcloud = sendcloudClient(config.sendcloud!);
        const origin = 'http://127.0.0.1:' + (local!.address() as AddressInfo).port;
        const call = async (user: User, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
          fetch(origin + path, {
            method,
            headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
        /** An order for a £20 club with the cheapest postage service chosen, paid. */
        const paidOrder = async () => {
          const item = await newListing(seller, 2000);
          const offered = ((await (await call(bob, '/api/orders/postage', { listing_id: item })).json()) as any)
            .options;
          assert.ok(Array.isArray(offered) && offered.length, 'postage services are offered');
          const made = await call(bob, '/api/orders', {
            listing_id: item,
            protection_start: true,
            request_id: randomUUID(),
            postage_option: offered[0].code,
            postage_pence: offered[0].pence,
          });
          assert.equal(made.status, 201);
          const row = await dbOrder(((await made.json()) as any).order.id);
          await pay(row);
          return row.id as string;
        };
        const address = { name: 'Test Seller', line1: '1 Test Fairway', city: 'Leeds', postcode: 'LS1 4AP' };
        assert.equal((await call(seller, '/api/me/sending-address', address, 'PUT')).status, 200);
        const made: string[] = [];
        try {
          const id = await paidOrder();
          made.push(id);
          // Before the label is bought there is nothing to download.
          assert.equal((await call(seller, `/api/orders/${id}/label`)).status, 404);
          const ran = (await settleOrders(admin, payments, sendcloud)) as Record<string, number>;
          assert.ok(ran.labels_bought >= 1, JSON.stringify(ran));
          const labelled = await dbOrder(id);
          assert.ok(labelled.label_parcel && labelled.label_shipment && labelled.label_at, 'the label is on the order');
          assert.ok(labelled.label_tracking.length >= 6, 'with a tracking number');
          // Sendcloud's real tracking answer for a label nobody has handed over moves nothing (ORD-19):
          // the order stays "paid" through the runs below. A test label never travels, so a real
          // carrier scan is not proved here.
          const journey = await sendcloud.tracking(labelled.label_tracking.split(/\s+/).pop());
          assert.ok(Array.isArray(journey), 'tracking answered');
          assert.equal(parcelProgress(journey), null, JSON.stringify(journey));
          // A second run buys nothing more for it.
          await settleOrders(admin, payments, sendcloud);
          assert.deepEqual(
            [(await dbOrder(id)).label_parcel, (await dbOrder(id)).status],
            [labelled.label_parcel, 'paid'],
          );
          // The seller downloads a PDF; the buyer cannot.
          const pdf = await call(seller, `/api/orders/${id}/label`);
          assert.equal(pdf.status, 200);
          assert.equal(pdf.headers.get('content-type'), 'application/pdf');
          assert.equal(
            Buffer.from(await pdf.arrayBuffer())
              .subarray(0, 4)
              .toString(),
            '%PDF',
          );
          assert.equal((await call(bob, `/api/orders/${id}/label`)).status, 404);
          // The seller marks it posted without typing: the label's tracking number is used.
          assert.equal((await call(seller, `/api/orders/${id}/dispatch`, {})).status, 200);
          const posted = await dbOrder(id);
          assert.deepEqual([posted.status, posted.tracking], ['dispatched', labelled.label_tracking]);
          assert.equal((await call(seller, `/api/orders/${id}/label`)).status, 404, 'no download once posted');
          // The buyer accepts, and the seller is paid the item price: the postage went on the label.
          await api(bob, `/api/orders/${id}/accept`, {});
          await until(
            async () => (await settleOrders(admin, payments, sendcloud), (await dbOrder(id)).funds === 'released'),
          );
          assert.equal((await stripe.transfers.retrieve((await dbOrder(id)).transfer_ref)).amount, 2000);

          // An order the seller never posts: it is refunded, and its unused label is cancelled.
          const unposted = await paidOrder();
          made.push(unposted);
          await settleOrders(admin, payments, sendcloud);
          assert.ok((await dbOrder(unposted)).label_parcel, 'a label was bought');
          await admin
            .from('orders')
            .update({ dispatch_by: new Date(Date.now() - 60_000).toISOString() })
            .eq('id', unposted);
          await until(async () => {
            await settleOrders(admin, payments, sendcloud);
            const row = await dbOrder(unposted);
            return row.status === 'cancelled' && row.funds === 'refunded' && Boolean(row.label_cancelled_at);
          });
        } finally {
          await admin.from('seller_addresses').delete().eq('seller_id', seller.id);
          // Leave no test label behind at the carrier if the check stopped part-way.
          for (const id of made) {
            const row = await dbOrder(id).catch(() => null);
            if (row?.label_shipment && !row.label_cancelled_at && !row.dispatched_at)
              await sendcloud.cancel(row.label_shipment).catch(() => {});
          }
        }
      },
    );
  // The next checks need migration 20261117210000_accounts_and_emails.sql.
  const accountsReady = !(await admin.from('profiles').select('suspended_at').limit(1)).error;
  if (!accountsReady)
    console.log(
      'SKIP suspension, account deletion and email queue: apply 20261117210000_accounts_and_emails.sql first',
    );
  else {
    await check('emails are queued for each order step, to the right person', async () => {
      const sold = await newListing(seller, 1100);
      const made = await reserve(alice, sold);
      await pay(made);
      await api(seller, `/api/orders/${made.id}/dispatch`, { text: 'Royal Mail AB123456789GB' });
      await api(alice, `/api/orders/${made.id}/confirm_delivery`, {});
      await api(alice, `/api/orders/${made.id}/accept`, {});
      const rows = (
        await admin.from('email_outbox').select('user_id,template,sent_at').eq('data->>order_id', made.id).order('id')
      ).data!;
      assert.deepEqual(
        rows.map(row => `${row.user_id === alice.id ? 'buyer' : 'seller'}:${row.template}`),
        [
          'buyer:order_paid',
          'seller:order_sold',
          'buyer:order_posted',
          'seller:order_delivered',
          'seller:order_completed',
        ],
      );
      assert.ok(
        rows.every(row => row.sent_at === null),
        'nothing is sent until an email provider is configured',
      );
      assert.equal((await api(alice, '/api/orders')).status, 200);
    });

    await check(
      'support can suspend a member: listings come off sale and they cannot list or be bought from',
      async () => {
        const origin = 'http://127.0.0.1:' + (local!.address() as AddressInfo).port;
        const support = async (user: User, path: string, body: unknown) => {
          const response = await fetch(origin + path, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          return { status: response.status, data: (await response.json()) as any };
        };
        const onSale = await newListing(seller, 1300);
        assert.equal(
          (await support(alice, `/api/admin/users/${seller.id}/suspend`, { suspended: true, note: 'not allowed' }))
            .status,
          404,
        );
        assert.equal(
          (await support(boss, `/api/admin/users/${boss.id}/suspend`, { suspended: true, note: 'myself' })).status,
          409,
        );
        assert.equal(
          (
            await support(boss, `/api/admin/users/${seller.id}/suspend`, {
              suspended: true,
              note: 'Automated test: suspend',
            })
          ).status,
          200,
        );
        assert.equal(await listingStatus(onSale), 'archived');
        const blocked = await api(seller, '/api/listings', {
          private_seller: true,
          genuine_undamaged: true,
          name: 'TEST while suspended',
          brand: 'Automated',
          category: 'Putters',
          condition: 'Good',
          price_pence: 1000,
          location: 'Test',
        });
        assert.notEqual(blocked.status, 201, 'a suspended member cannot list');
        assert.equal(
          (
            await support(boss, `/api/admin/users/${seller.id}/suspend`, {
              suspended: false,
              note: 'Automated test: restore',
            })
          ).status,
          200,
        );
        listings.push(
          (
            await api(seller, '/api/listings', {
              private_seller: true,
              genuine_undamaged: true,
              name: 'TEST after restore',
              brand: 'Automated',
              category: 'Putters',
              condition: 'Good',
              price_pence: 1000,
              location: 'Test',
            })
          ).data.listing.id,
        );
      },
    );

    await check('a member can delete their account once no order is in progress; sign-in then fails', async () => {
      // Carol sells one club and has saved another; Alice has an order in progress.
      const carols = (
        await api(carol, '/api/listings', {
          private_seller: true,
          genuine_undamaged: true,
          name: 'TEST carol club',
          brand: 'Automated',
          category: 'Putters',
          condition: 'Good',
          price_pence: 1000,
          location: 'Test',
        })
      ).data.listing.id;
      listings.push(carols);
      const open = await newListing(seller, 1400);
      assert.equal((await api(carol, `/api/me/favourites/${open}`, {}, 'PUT')).status, 200);
      const inProgress = await reserve(alice, open);
      assert.equal((await api(alice, '/api/me/delete', { confirm: 'DELETE' })).status, 409);
      await api(alice, `/api/orders/${inProgress.id}/cancel`, {});
      assert.equal((await api(carol, '/api/me/delete', { confirm: 'yes' })).status, 400);
      assert.equal((await api(null, '/api/me/delete', { confirm: 'DELETE' })).status, 401);
      const closed = await api(carol, '/api/me/delete', { confirm: 'DELETE' });
      assert.equal(closed.status, 200, JSON.stringify(closed.data));
      const profile = (await admin.from('profiles').select('display_name,deleted_at').eq('id', carol.id).single())
        .data!;
      assert.ok(profile.display_name === 'Deleted member' && profile.deleted_at);
      assert.equal(await listingStatus(carols), 'archived');
      assert.equal(
        (await admin.from('favourites').select('listing_id', { count: 'exact', head: true }).eq('user_id', carol.id))
          .count,
        0,
      );
      const identity = (await admin.auth.admin.getUserById(carol.id)).data.user!;
      assert.equal(identity.email, `deleted-${carol.id}@deleted.invalid`);
      // The old session and the old email are both useless now.
      assert.notEqual(
        (
          await api(carol, '/api/listings', {
            private_seller: true,
            genuine_undamaged: true,
            name: 'TEST after deletion',
            brand: 'Automated',
            category: 'Putters',
            condition: 'Good',
            price_pence: 1000,
            location: 'Test',
          })
        ).status,
        201,
      );
      assert.ok(
        (identity as any).banned_until && Date.parse((identity as any).banned_until) > Date.now() + 365 * 86_400_000,
        'sign-in is blocked for good',
      );
      assert.equal((await api(alice, '/api/orders')).status, 200);
    });
  }
  console.log(`\nAll ${passed} hosted order checks passed.`);
} finally {
  local?.close();
  if (payoutRule) await admin.rpc('set_require_payouts', { p_required: true });
  // Refund anything still held by test orders, then remove every fixture.
  const ids = users.map(user => user.id);
  if (ids.length) {
    const orders = (await admin.from('orders').select('id,payment_ref,funds').in('seller_id', ids)).data || [];
    for (const order of orders)
      if (order.payment_ref && ['held', 'release_due', 'refund_due'].includes(order.funds)) {
        try {
          await stripe.refunds.create({ payment_intent: order.payment_ref });
        } catch {
          /* already refunded */
        }
      }
    const orderIds = orders.map(order => order.id);
    if (orderIds.length) {
      for (const table of ['reviews', 'order_events', 'payment_events', 'order_addresses'])
        await admin.from(table).delete().in('order_id', orderIds);
      await admin.from('orders').delete().in('id', orderIds);
    }
    const accounts = (await admin.from('seller_accounts').select('provider_account').in('seller_id', ids)).data || [];
    for (const account of accounts) {
      try {
        await stripe.v2.core.accounts.close(account.provider_account, { applied_configurations: ['recipient'] });
      } catch {
        /* left in sandbox */
      }
    }
    await admin.from('seller_accounts').delete().in('seller_id', ids);
    if (listings.length) await admin.from('listings').delete().in('id', listings);
    await admin
      .from('admin_actions')
      .delete()
      .in('admin_id', ids)
      .then(
        () => {},
        () => {},
      );
    await admin
      .from('email_outbox')
      .delete()
      .in('user_id', ids)
      .then(
        () => {},
        () => {},
      );
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    const left = await admin.from('listings').select('id', { count: 'exact', head: true }).in('seller_id', ids);
    console.log(
      `Cleanup: removed ${orderIds.length} test orders, ${listings.length} test listings, ${ids.length} test accounts${left.count ? ` (WARNING: ${left.count} listings remain)` : ''}.`,
    );
  }
}
