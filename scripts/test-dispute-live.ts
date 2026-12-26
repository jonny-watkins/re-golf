// Hosted acceptance for card disputes (rule PAY-09). Runs against the Render preview with Stripe TEST
// keys and disposable accounts, and removes everything it created.
// Each order is paid with Stripe's test card that opens a real dispute at once. The dispute is then
// decided at Stripe (its test mode decides by the evidence text), and the check waits for the preview
// to find out and act, by itself.
//   npx tsx scripts/test-dispute-live.ts
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const env = dotenv.parse(readFileSync('.env'));
const config = readConfig(env as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
const base = 'https://re-golf-development.onrender.com';
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const cookie = { Cookie: 'relofted_preview=' + createHash('sha256').update(previewPassword).digest('hex') };
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const stripe = new Stripe(config.stripeSecretKey);

type User = { id: string; token: string; email: string };
type Order = { id: string; total_pence: number };
let local: Server | undefined;
const users: User[] = [];
const listings: string[] = [];
let payoutRule = false,
  stage = 'fixtures';
const step = (name: string) => {
  stage = name;
  console.log('…', name);
};
async function call(origin: string, user: User, path: string, body?: unknown) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...cookie, Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}
const api = (user: User, path: string, body?: unknown) => call(base, user, path, body);
const dbOrder = async (id: string) => (await admin.from('orders').select('*').eq('id', id).single()).data!;
const state = async (id: string) => {
  const order = await dbOrder(id);
  return [order.status, order.funds, order.dispute_outcome].join(' ');
};
async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, seconds = 60) {
  for (let i = 0; i < seconds / 2; i++) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Timed out waiting for ' + what);
}
/** Sends the preview an event signed the way Stripe signs them. */
async function tell(type: string, object: unknown) {
  const payload = JSON.stringify({ id: 'evt_test_' + randomUUID(), object: 'event', type, data: { object } });
  const response = await fetch(base + '/api/stripe/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: config.stripeWebhookSecret }),
    },
    body: payload,
  });
  assert.equal(response.status, 200, type);
}
/**
 * A listing bought with the card that opens a dispute. The payment is taken before the preview knows
 * the order is paid, so that Stripe's own "dispute opened" message, if the preview's webhook asks for
 * it, finds no order and is dropped: the check then decides when the preview learns of the dispute.
 */
async function disputedPurchase(seller: User, buyer: User, price: number) {
  const made = await api(seller, '/api/listings', {
    private_seller: true,
    genuine_undamaged: true,
    name: 'TEST DISPUTE do not buy',
    brand: 'Automated',
    category: 'Putters',
    condition: 'Good',
    price_pence: price,
    location: 'Test',
  });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  listings.push(made.data.listing.id);
  const reserved = await api(buyer, '/api/orders', {
    listing_id: made.data.listing.id,
    request_id: randomUUID(),
    protection_start: true,
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.data));
  const order = reserved.data.order as Order;
  const session = await stripe.checkout.sessions.retrieve((await dbOrder(order.id)).checkout_ref);
  const intent = await stripe.paymentIntents.create({
    amount: order.total_pence,
    currency: 'gbp',
    payment_method: 'pm_card_createDispute',
    confirm: true,
    automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    transfer_group: order.id,
    metadata: { order_id: order.id },
  });
  const dispute = await until('the dispute at Stripe', async () => {
    const found = (await stripe.disputes.list({ payment_intent: intent.id, limit: 1 })).data[0];
    return found?.status === 'needs_response' ? found : null;
  });
  await new Promise(resolve => setTimeout(resolve, 15_000));
  await tell('checkout.session.completed', {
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
  });
  assert.equal(await state(order.id), 'paid held ');
  return { order, intent: intent.id, dispute: dispute.id };
}
const opened = (purchase: { intent: string; dispute: string }) =>
  tell('charge.dispute.created', { id: purchase.dispute, payment_intent: purchase.intent });
/** Stripe's test mode decides a dispute by this text in the evidence. */
async function decide(dispute: string, outcome: 'won' | 'lost') {
  await stripe.disputes.update(dispute, {
    evidence: { uncategorized_text: outcome === 'won' ? 'winning_evidence' : 'losing_evidence' },
  });
  await until('Stripe to close the dispute', async () => (await stripe.disputes.retrieve(dispute)).status === outcome);
}
/** The preview finds out by itself: from Stripe's message if its webhook asks for it, else within five minutes. */
const previewLearns = (order: string, want: string) =>
  until(`the preview to record "${want}"`, async () => (await state(order)) === want, 420);
const transferred = async (order: string) => {
  let total = 0;
  for await (const transfer of stripe.transfers.list({ transfer_group: order, limit: 100 }))
    total += transfer.amount - transfer.amount_reversed;
  return total;
};
const refunded = async (intent: string) =>
  (await stripe.refunds.list({ payment_intent: intent })).data.reduce((sum, refund) => sum + refund.amount, 0);
const trail = async (order: string) =>
  (await admin.from('order_events').select('action').eq('order_id', order).order('id')).data!.map(
    event => event.action,
  );

try {
  {
    const rule = await admin.rpc('set_require_payouts', { p_required: false });
    payoutRule = !rule.error;
  }
  for (let i = 0; i < 3; i++) {
    const email = `dispute-test-${randomUUID()}@example.com`,
      password = randomUUID() + 'Aa1!';
    const made = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: 'Dispute test ' + i },
    });
    assert.ok(!made.error, made.error?.message);
    const login = await createClient(config.supabaseUrl, config.publishableKey, options).auth.signInWithPassword({
      email,
      password,
    });
    assert.ok(!login.error, login.error?.message);
    users.push({ id: made.data.user!.id, token: login.data.session!.access_token, email });
  }
  const [seller, buyer, boss] = users;
  // Support decisions go through this build run locally, against the same database and Stripe sandbox,
  // with a test administrator: the preview's own administrators are real people.
  local = createApp({ ...config, adminEmails: [boss.email], previewPassword: '' }).listen(0, '127.0.0.1');
  await once(local, 'listening');
  const origin = 'http://127.0.0.1:' + (local.address() as AddressInfo).port;
  const resolve = (order: string, decision: 'release' | 'refund') =>
    call(origin, boss, `/api/admin/orders/${order}/resolve`, { decision, note: 'Automated test: card dispute' });
  // A seller account that can be paid, set up through Stripe's API (test mode only).
  const account = await stripe.v2.core.accounts.create({
    contact_email: seller.email,
    display_name: 'Dispute test seller',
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
    defaults: { currency: 'gbp', responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
  });
  const saved = await admin
    .from('seller_accounts')
    .upsert({ seller_id: seller.id, provider_account: account.id, payouts_enabled: true });
  assert.ok(!saved.error, saved.error?.message);

  step('1. disputed before the seller is paid: nothing can be paid or refunded while the bank decides');
  const first = await disputedPurchase(seller, buyer, 1500);
  await opened(first);
  assert.equal(await state(first.order.id), 'disputed held open');
  for (const decision of ['refund', 'release'] as const) {
    const refused = await resolve(first.order.id, decision);
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.match(refused.data.error, /bank has not decided this card dispute yet/);
  }
  assert.equal(await state(first.order.id), 'disputed held open');
  // What Stripe itself does when a disputed payment is refunded (the plan asked).
  const refusal = await stripe.refunds.create({ payment_intent: first.intent }).then(
    () => null,
    (error: Stripe.errors.StripeError) => error,
  );
  assert.ok(refusal, 'Stripe refuses to refund a payment while its dispute is open');
  console.log(`   Stripe refuses a refund of a disputed payment: ${refusal.code} (${refusal.type})`);

  step('1. the bank finds for the buyer: the order closes by itself and Relofted pays nothing');
  await decide(first.dispute, 'lost');
  await previewLearns(first.order.id, 'cancelled refunded lost');
  assert.equal((await dbOrder(first.order.id)).refund_ref, first.dispute);
  assert.deepEqual([await refunded(first.intent), await transferred(first.order.id)], [0, 0]);
  assert.deepEqual((await trail(first.order.id)).slice(-2), ['chargeback', 'dispute_lost']);
  const told = await admin
    .from('email_outbox')
    .select('template')
    .eq('user_id', seller.id)
    .eq('template', 'dispute_lost');
  assert.equal(told.data?.length, 1, 'the seller is sent one email about the lost dispute');
  const closed = await resolve(first.order.id, 'release');
  assert.equal(closed.status, 409, 'a closed order cannot be paid out: ' + JSON.stringify(closed.data));

  step('2. disputed after the seller was paid: the payout is taken back and waits for the bank');
  const second = await disputedPurchase(seller, buyer, 2500);
  assert.equal(
    (await api(seller, `/api/orders/${second.order.id}/dispatch`, { text: 'Parcelforce PF123456789GB' })).status,
    200,
  );
  assert.equal((await api(buyer, `/api/orders/${second.order.id}/accept`, {})).status, 200);
  await until('the seller to be paid', async () => (await state(second.order.id)) === 'completed released ', 420);
  const firstPayout = (await dbOrder(second.order.id)).transfer_ref;
  assert.equal(await transferred(second.order.id), 3095);
  await opened(second);
  await until(
    'the payout to be taken back',
    async () => (await state(second.order.id)) === 'disputed reversed open',
    420,
  );
  assert.equal(await transferred(second.order.id), 0);
  const waiting = await resolve(second.order.id, 'release');
  assert.equal(waiting.status, 409, JSON.stringify(waiting.data));
  assert.match(waiting.data.error, /bank has not decided this card dispute yet/);

  step('2. the bank finds for Relofted: support pays the seller again, with a new payout');
  await decide(second.dispute, 'won');
  await previewLearns(second.order.id, 'disputed reversed won');
  const paidAgain = await resolve(second.order.id, 'release');
  assert.equal(paidAgain.status, 200, JSON.stringify(paidAgain.data));
  await until('the second payout', async () => (await state(second.order.id)) === 'completed released won', 420);
  const secondPayout = (await dbOrder(second.order.id)).transfer_ref;
  assert.notEqual(secondPayout, firstPayout, 'a new payout, not the answer to the first');
  assert.equal(await transferred(second.order.id), 3095, 'the seller has been paid once, in the end');
  assert.equal(await refunded(second.intent), 0);

  // Rule PAY-10. (Support choosing to refund the buyer in place of the second payout is proved against
  // the database in memory, in tests/card-dispute.test.ts: a third dispute here would add seven minutes.)
  step('3. once the seller has been paid again the sale is final: support cannot refund it');
  const refund = await resolve(second.order.id, 'refund');
  assert.equal(refund.status, 409, JSON.stringify(refund.data));
  assert.match(refund.data.error, /sale is final/);
  assert.equal(await state(second.order.id), 'completed released won');
  assert.deepEqual(
    [await refunded(second.intent), await transferred(second.order.id)],
    [0, 3095],
    'the buyer has not been refunded and the seller keeps the one payout',
  );
  console.log('   history:', (await trail(second.order.id)).join(', '));

  console.log(
    '\nCard dispute check passed: frozen while the bank decides, closed by itself when lost, paid again when won, and final once paid.',
  );
} catch (error) {
  console.log(
    'FAILED at:',
    stage,
    '\n ',
    error instanceof Error ? error.message.split('\n').slice(0, 8).join('\n  ') : error,
  );
  process.exitCode = 1;
} finally {
  local?.close();
  if (payoutRule) await admin.rpc('set_require_payouts', { p_required: true });
  const ids = users.map(user => user.id);
  if (ids.length) {
    const orders = (await admin.from('orders').select('id,payment_ref,funds').in('seller_id', ids)).data || [];
    for (const order of orders) {
      // Leave the sandbox tidy: take back any payout and refund anything still held. A payment the
      // bank took back cannot be refunded, and Stripe says so.
      for await (const transfer of stripe.transfers.list({ transfer_group: order.id, limit: 100 }))
        if (!transfer.reversed) await stripe.transfers.createReversal(transfer.id).catch(() => {});
      if (order.payment_ref && ['held', 'release_due', 'refund_due', 'reversed', 'released'].includes(order.funds))
        await stripe.refunds.create({ payment_intent: order.payment_ref }).catch(() => {});
    }
    const orderIds = orders.map(order => order.id);
    if (orderIds.length) {
      for (const table of ['order_events', 'payment_events', 'order_addresses'])
        await admin.from(table).delete().in('order_id', orderIds);
      await admin.from('orders').delete().in('id', orderIds);
    }
    const accounts = (await admin.from('seller_accounts').select('provider_account').in('seller_id', ids)).data || [];
    for (const account of accounts)
      await stripe.v2.core.accounts
        .close(account.provider_account, { applied_configurations: ['recipient'] })
        .catch(() => {});
    await admin.from('seller_accounts').delete().in('seller_id', ids);
    if (listings.length) await admin.from('listings').delete().in('id', listings);
    for (const table of ['admin_actions', 'email_outbox'])
      await admin
        .from(table)
        .delete()
        .in(table === 'admin_actions' ? 'admin_id' : 'user_id', ids)
        .then(
          () => {},
          () => {},
        );
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    console.log(
      `Cleanup: removed ${orderIds.length} test orders, ${listings.length} test listings and ${ids.length} test accounts.`,
    );
  }
}
