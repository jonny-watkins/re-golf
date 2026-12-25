// Browser check on the Render preview of what a buyer sees when their card is declined, and that
// they can still complete the purchase afterwards. The buyer pays on Stripe's hosted test-mode
// page with Stripe's "declined" test card, comes back to Relofted, then pays with a working card.
// Uses headless Edge, Stripe TEST keys and disposable accounts; removes its fixtures.
//   npm run test:declined:browser
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { chromium, type Frame, type Locator, type Page } from 'playwright';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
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
// Stripe's documented test cards: the first is always declined, the second always succeeds.
const declinedCard = '4000000000000002';
const workingCard = '4242424242424242';
const shots = 'artifacts/declined-card/';
mkdirSync(shots, { recursive: true });
type User = { id: string; email: string; password: string; token: string };
const users: User[] = [];
let listing = '',
  stage = 'fixtures',
  shot = 0;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let page: Page | undefined;
const snap = async (name: string) => {
  await page
    ?.screenshot({ path: `${shots}${String(++shot).padStart(2, '0')}-${name}.png`, fullPage: true })
    .catch(() => {});
};
const step = (name: string) => {
  stage = name;
  console.log('…', name);
};
const dbOrder = async () =>
  (
    await admin
      .from('orders')
      .select('*')
      .eq('listing_id', listing)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
  ).data;
async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, seconds = 60) {
  for (let i = 0; i < seconds; i++) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Timed out waiting for ' + what);
}
/** Stripe renders its forms inside frames; find a visible control in any of them. */
async function inFrames(find: (root: Frame) => Locator, seconds = 30): Promise<Locator> {
  for (let i = 0; i < seconds * 2; i++) {
    for (const frame of page!.frames()) {
      const found = find(frame).first();
      if (await found.isVisible().catch(() => false)) return found;
    }
    await page!.waitForTimeout(500);
  }
  throw new Error('Control not found in any frame');
}
/** Types into a Stripe field, replacing anything Stripe has kept from an earlier attempt. */
async function type(find: (root: Frame) => Locator, value: string) {
  const control = await inFrames(find);
  await control.click();
  await control.press('Control+A');
  await control.press('Delete');
  await control.pressSequentially(value, { delay: 30 });
}
async function fillCard(number: string) {
  await type(root => root.getByPlaceholder('Card number'), number);
  await type(root => root.getByPlaceholder('MM / YY'), '1234');
  await type(root => root.getByPlaceholder('Security code'), '123');
}
/** Fills the delivery address on Stripe's page, unless Stripe still shows the one typed earlier. */
async function fillAddress() {
  const name = await inFrames(root => root.getByPlaceholder('Full name'), 20).catch(() => null);
  if (!name || (await name.inputValue().catch(() => ''))) return;
  await type(root => root.getByPlaceholder('Full name'), 'Test Buyer');
  await type(root => root.getByPlaceholder('Address', { exact: true }), '10 Downing Street');
  await page!.waitForTimeout(2500);
  // Skip Stripe's address suggestions and enter the rest by hand.
  const manual = await inFrames(root => root.getByRole('button', { name: 'Enter address manually' }), 3).catch(
    () => null,
  );
  if (manual) await manual.click();
  else await page!.keyboard.press('Escape');
  await type(root => root.locator('#shippingAddress-localityInput'), 'London');
  await type(root => root.locator('#shippingAddress-postalCodeInput'), 'SW1A 2AA');
}
const pressPay = async () => (await inFrames(root => root.getByRole('button', { name: 'Pay', exact: true }))).click();

let payoutRule = false,
  fee = 95;
const gbp = (pence: number) => '£' + (pence / 100).toFixed(2);

try {
  {
    const rule = await admin.rpc('set_require_payouts', { p_required: false });
    payoutRule = !rule.error;
    if (payoutRule) fee = Math.max(95, Number(rule.data.fee_min_pence));
  }
  const total = 1095 + fee;
  for (const name of ['seller', 'buyer']) {
    const email = `orders-browser-${name}-${randomUUID()}@example.com`,
      password = randomUUID() + 'Aa1!';
    const made = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: 'Browser test ' + name },
    });
    assert.ok(!made.error, made.error?.message);
    const login = await createClient(config.supabaseUrl, config.publishableKey, options).auth.signInWithPassword({
      email,
      password,
    });
    users.push({ id: made.data.user!.id, email, password, token: login.data.session!.access_token });
  }
  const [seller, buyer] = users;
  // The name must not contain the word Stripe's message is recognised by.
  const title = 'Card check putter ' + randomUUID().slice(0, 6);
  const made = await fetch(base + '/api/listings', {
    method: 'POST',
    headers: { ...cookie, Authorization: 'Bearer ' + seller.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      private_seller: true,
      genuine_undamaged: true,
      name: title,
      brand: 'Automated',
      category: 'Putters',
      condition: 'Good',
      price_pence: 500,
      location: 'Test',
    }),
  });
  assert.equal(made.status, 201);
  listing = ((await made.json()) as any).listing.id;

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({
    httpCredentials: { username: 'preview', password: previewPassword },
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
  });
  page = await context.newPage();

  step('buyer signs in and is sent to Stripe to pay');
  await page.goto(base);
  await page
    .locator('#connection-status')
    .filter({ hasText: 'Payments are in test mode' })
    .waitFor({ timeout: 120_000 });
  await page.locator('#account-button').click();
  await page.locator('#auth-email').fill(buyer.email);
  await page.locator('#auth-password').fill(buyer.password);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
  await page.locator('#search-input').fill(title);
  await page.locator('.listing').filter({ hasText: title }).locator('[data-listing]').click();
  await page.locator('#checkout-button').filter({ hasText: 'Buy now' }).click();
  await page
    .locator('#checkout-button')
    .filter({ hasText: `Pay ${gbp(total)} securely` })
    .waitFor();
  await page.locator('#protection-start').check();
  await page.locator('#checkout-button').click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  await page.getByText('Tracked delivery').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(5000);

  step('the card is declined: Stripe says so and keeps the buyer on its page');
  await fillAddress();
  await fillCard(declinedCard);
  await pressPay();
  const declined = await inFrames(root => root.getByText(/card (was|has been) declined/i), 45);
  const stripeMessage = (await declined.innerText()).replace(/\s+/g, ' ').trim();
  console.log('   Stripe shows:', JSON.stringify(stripeMessage));
  await snap('stripe-declined');
  assert.match(page.url(), /checkout\.stripe\.com/, 'the buyer stays on the payment page to try another card');

  step('nothing was charged: the order is still unpaid and the item is still reserved for the buyer');
  let order = (await dbOrder())!;
  assert.deepEqual([order.status, order.funds, order.payment_ref], ['awaiting_payment', 'none', null]);
  assert.ok(Date.parse(order.expires_at) > Date.now(), 'the reservation has not been cut short');
  const item = (await admin.from('listings').select('status').eq('id', listing).single()).data!;
  assert.equal(item.status, 'reserved');
  const events = (await admin.from('payment_events').select('action').eq('order_id', order.id)).data || [];
  assert.deepEqual(
    events.filter(event => event.action === 'payment_succeeded'),
    [],
    'no payment was recorded',
  );

  step('buyer goes back to Relofted: told the payment was not completed, with Pay and Cancel');
  const back = await inFrames(root => root.locator('a[href*="cancelled=1"], a[aria-label^="Back"]'), 5).catch(
    () => null,
  );
  if (back) await back.click();
  else {
    console.log("   Stripe's back link was not found, so the same address was opened directly");
    await page.goto(`${base}/?order=${order.id}&cancelled=1`);
  }
  await page.waitForURL(url => url.origin === base, { timeout: 60_000 });
  await page.locator('#orders-dialog[open]').waitFor({ timeout: 60_000 });
  await page.locator('#orders-status').filter({ hasText: 'Payment was not completed' }).waitFor({ timeout: 30_000 });
  const notice = (await page.locator('#orders-status').innerText()).trim();
  const purchase = page.locator('#orders-purchases .order-row').filter({ hasText: title });
  // A buyer sees their own purchase before the set-up prompts meant for sellers.
  assert.ok(
    await page.evaluate(() =>
      Boolean(
        document
          .getElementById('orders-purchases')!
          .compareDocumentPosition(document.getElementById('orders-payouts')!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
    'purchases come before the seller prompts',
  );
  await purchase.filter({ hasText: 'Not yet paid' }).waitFor({ timeout: 30_000 });
  const row = (await purchase.innerText()).replace(/\s+/g, ' ').trim();
  console.log('   Relofted shows:', JSON.stringify(notice));
  console.log('   Order row:', JSON.stringify(row));
  assert.match(row, /Reserved for you until .+ Not yet paid\./);
  assert.ok(await purchase.getByRole('button', { name: `Pay ${gbp(total)}` }).isVisible(), 'a Pay button is offered');
  assert.ok(await purchase.getByRole('button', { name: 'Cancel' }).isVisible(), 'a Cancel button is offered');
  await snap('relofted-not-completed');

  step('buyer pays again with a working card and the order goes through');
  await purchase.getByRole('button', { name: `Pay ${gbp(total)}` }).click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  await page.getByText('Tracked delivery').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(5000);
  await fillAddress();
  await fillCard(workingCard);
  await snap('stripe-second-attempt');
  await pressPay();
  await page.waitForURL(url => url.origin === base, { timeout: 90_000 });
  order = await until('the payment to be confirmed', async () => {
    const found = await dbOrder();
    return found?.status === 'paid' ? found : null;
  });
  assert.deepEqual([order.status, order.funds], ['paid', 'held']);
  const intent = await stripe.paymentIntents.retrieve(order.payment_ref);
  assert.deepEqual([intent.status, intent.amount_received], ['succeeded', total]);
  const charges = await stripe.charges.list({ payment_intent: order.payment_ref, limit: 10 });
  const outcomes = charges.data.map(charge => charge.status).sort();
  console.log('   Stripe charges for this order:', outcomes.join(', '));
  assert.equal(outcomes.filter(status => status === 'succeeded').length, 1, 'the buyer was charged exactly once');
  await page.locator('#orders-dialog[open]').waitFor({ timeout: 30_000 });
  await until(
    'the orders screen to show the payment',
    async () => {
      await page!.locator('#orders-refresh').click();
      await page!.waitForTimeout(1500);
      return /Paid\. Relofted is holding your payment/.test(await page!.locator('#orders-dialog').innerText());
    },
    40,
  );
  await snap('relofted-paid');
  console.log(
    '\nDeclined card check passed: Stripe refused the card and said so, nothing was charged, the item stayed reserved, Relofted offered Pay and Cancel, and a second card completed the order with one charge.',
  );
} catch (error) {
  await snap('failure');
  console.log(
    'FAILED at:',
    stage,
    '\n ',
    error instanceof Error ? error.message.split('\n').slice(0, 8).join('\n  ') : error,
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (payoutRule) await admin.rpc('set_require_payouts', { p_required: true });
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
      for (const table of ['order_events', 'payment_events', 'order_addresses'])
        await admin.from(table).delete().in('order_id', orderIds);
      await admin.from('orders').delete().in('id', orderIds);
    }
    await admin.from('seller_accounts').delete().in('seller_id', ids);
    if (listing) await admin.from('listings').delete().eq('id', listing);
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    console.log(`Cleanup: removed ${orderIds.length} order(s), the test listing and ${ids.length} test accounts.`);
  }
}
