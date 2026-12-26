// Browser check of in-app postage (plan tasks 9 and 10): the buyer chooses a postage service and sees
// the total change; Relofted buys the label; the seller downloads it and marks the parcel posted
// without typing a tracking number.
//
// The test site has no Sendcloud keys, so this runs the built site on this computer against the
// development database and Stripe TEST keys, with the Sendcloud keys from the local settings file.
// Only Sendcloud's free test label is ever made. Removes what it creates.
//   npm run build, then npm run test:labels:browser
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import helmet from 'helmet';
import { chromium, type Page } from 'playwright';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { settleOrders } from '../server/orders.js';
import { listingPages } from '../server/pages.js';
import { stripePayments } from '../server/payments.js';
import { contentSecurityPolicy } from '../server/security-headers.js';
import { sendcloudClient } from '../server/sendcloud.js';
import { builtSiteFiles } from '../server/static-files.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const port = 4317;
const origin = `http://127.0.0.1:${port}`;
// This computer's own address, no preview password and no Render settings: the site as a visitor sees it.
const config = readConfig({
  ...process.env,
  APP_ORIGIN: origin,
  PORT: String(port),
  PREVIEW_ACCESS_PASSWORD: '',
  RENDER: '',
});
assertDevelopmentOnly(config);
if (!config.sendcloud) throw new Error('This check needs the Sendcloud keys in the local settings file.');
assert.equal(config.sendcloud.testLabels, true, 'this check must never buy a real label');
const site = path.join('dist', 'client');
if (!existsSync(path.join(site, 'index.html'))) throw new Error('Build the site first: npm run build');

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const stripe = new Stripe(config.stripeSecretKey);
const payments = stripePayments(config.stripeSecretKey, config.stripeWebhookSecret, config.stripeConnectWebhookSecret);
const sendcloud = sendcloudClient(config.sendcloud);
const shots = path.join('artifacts', 'postage-flow');
mkdirSync(shots, { recursive: true });
type User = { id: string; email: string; password: string; token: string };
const users: User[] = [];
const pages: Page[] = [];
let stage = 'fixtures',
  shot = 0,
  listing = '';
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const snap = (page: Page, name: string) =>
  page
    .screenshot({ path: path.join(shots, `${String(++shot).padStart(2, '0')}-${name}.png`), fullPage: true })
    .catch(() => {});
const step = (name: string) => {
  stage = name;
  console.log('…', name);
};
const gbp = (pence: number) => '£' + (pence / 100).toFixed(2);
async function api(user: User, route: string, body: unknown, method = 'POST') {
  const response = await fetch(origin + route, {
    method,
    headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}
const dbOrder = async () =>
  (await admin.from('orders').select('*').eq('listing_id', listing).order('created_at').limit(1).maybeSingle()).data;
async function signIn(page: Page, user: User) {
  await page.goto(origin);
  await page
    .locator('#connection-status')
    .filter({ hasText: 'Payments are in test mode' })
    .waitFor({ timeout: 60_000 });
  await page.locator('#account-button').click();
  await page.locator('#auth-email').fill(user.email);
  await page.locator('#auth-password').fill(user.password);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
}

// The built site, served as the real server serves it.
const app = createApp(config);
app.use(helmet.contentSecurityPolicy({ useDefaults: false, directives: contentSecurityPolicy(config) }));
app.use(builtSiteFiles(path.resolve(site)));
const pageHtml = readFileSync(path.resolve(site, 'index.html'), 'utf8');
listingPages(app, app.publicClient, config.origin, () => pageHtml);
const server = app.listen(port, '127.0.0.1');
await once(server, 'listening');

let payoutRule = false;
try {
  payoutRule = !(await admin.rpc('set_require_payouts', { p_required: false })).error;
  for (const name of ['seller', 'buyer']) {
    const email = `orders-postage-${name}-${randomUUID()}@example.com`,
      password = randomUUID() + 'Aa1!';
    const made = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: 'Postage test ' + name },
    });
    assert.ok(!made.error, made.error?.message);
    const login = await createClient(config.supabaseUrl, config.publishableKey, options).auth.signInWithPassword({
      email,
      password,
    });
    users.push({ id: made.data.user!.id, email, password, token: login.data.session!.access_token });
  }
  const [seller, buyer] = users;
  const sending = { name: 'Test Seller', line1: '1 Test Fairway', city: 'Leeds', postcode: 'LS1 4AP' };
  assert.equal((await api(seller, '/api/me/sending-address', sending, 'PUT')).status, 200);
  const title = 'Postage test balls ' + randomUUID().slice(0, 6);
  // A small parcel, so that several carriers offer a price and there is a real choice.
  const made = await api(seller, '/api/listings', {
    private_seller: true,
    genuine_undamaged: true,
    name: title,
    brand: 'Automated',
    category: 'Balls',
    condition: 'Good',
    price_pence: 2000,
    location: 'Test',
  });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  listing = made.data.listing.id;

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = () =>
    browser!.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB', acceptDownloads: true });
  const buyerPage = await (await context()).newPage();
  pages.push(buyerPage);

  step('the buyer is offered postage services, cheapest first and already chosen');
  await signIn(buyerPage, buyer);
  await buyerPage.locator('#search-input').fill(title);
  await buyerPage.locator('.listing').filter({ hasText: title }).locator('[data-listing]').click();
  await buyerPage.locator('#checkout-button').filter({ hasText: 'Buy now' }).click();
  const choice = buyerPage.locator('fieldset.postage-choice');
  await choice.waitFor({ timeout: 30_000 });
  assert.equal(await choice.locator('legend').innerText(), 'Choose your postage');
  const offered = await choice.locator('label').evaluateAll(labels =>
    labels.map(label => ({
      text: (label.textContent || '').trim(),
      checked: (label.querySelector('input') as HTMLInputElement).checked,
    })),
  );
  console.log('   offered: ' + offered.map(option => option.text).join(' | '));
  assert.ok(offered.length >= 2 && offered.length <= 3, 'two or three services for a small parcel');
  assert.deepEqual(
    offered.map(option => option.checked),
    offered.map((_, index) => index === 0),
    'only the cheapest starts chosen',
  );
  const prices = offered.map(option => Math.round(Number(option.text.match(/£(\d+\.\d\d)$/)![1]) * 100));
  assert.deepEqual(
    prices,
    [...prices].sort((a, b) => a - b),
    'cheapest first',
  );
  const lines = async () => (await buyerPage.locator('#price-breakdown .price-lines').innerText()).replace(/\s+/g, ' ');
  // The fee is the server's own figure, read from the screen (its rules are proved elsewhere).
  const fee = Math.round(Number((await lines()).match(/Buyer protection fee: £(\d+\.\d\d)/)![1]) * 100);
  const total = (postage: number) => 2000 + fee + postage;
  assert.ok((await lines()).includes(`Tracked postage: ${gbp(prices[0])}`), await lines());
  assert.ok((await lines()).includes(`Total to pay: ${gbp(total(prices[0]))}`), await lines());
  await snap(buyerPage, 'postage-choice');

  step('choosing another service changes the postage and the total');
  await choice.locator('input[type=radio]').nth(1).check();
  assert.ok((await lines()).includes(`Tracked postage: ${gbp(prices[1])}`), await lines());
  assert.ok((await lines()).includes(`Total to pay: ${gbp(total(prices[1]))}`), await lines());
  await buyerPage
    .locator('#checkout-button')
    .filter({ hasText: `Pay ${gbp(total(prices[1]))} securely` })
    .waitFor();
  // By keyboard too: the radios are one group, moved through with the arrow keys.
  await choice.locator('input[type=radio]').nth(1).press('ArrowUp');
  assert.ok((await lines()).includes(`Total to pay: ${gbp(total(prices[0]))}`), 'arrow key moves the choice');
  await choice.locator('input[type=radio]').nth(0).press('ArrowDown');
  await snap(buyerPage, 'postage-second-choice');
  const chosenName = offered[1].text.replace(/: £\d+\.\d\d$/, '');

  step("Stripe's payment page asks for that total and names the service");
  await buyerPage.locator('#protection-start').check();
  await buyerPage.locator('#checkout-button').click();
  await buyerPage.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  await buyerPage.getByText(`Postage: ${chosenName}`).first().waitFor({ timeout: 60_000 });
  await buyerPage.waitForTimeout(4000);
  await snap(buyerPage, 'stripe-checkout');
  let order = (await dbOrder())!;
  assert.deepEqual(
    [order.delivery_pence, order.postage_name, order.total_pence],
    [prices[1], chosenName, total(prices[1])],
  );
  const session = await stripe.checkout.sessions.retrieve(order.checkout_ref);
  assert.equal(session.amount_total, total(prices[1]));

  step('the buyer pays (a Stripe test payment, confirmed to this computer), and Relofted buys the label');
  // Paying on Stripe's own page is proved by test:orders:browser. Here the payment is made through
  // Stripe's API and confirmed with a signed event, because Stripe cannot reach this computer.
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
    id: 'evt_test_' + randomUUID(),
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
              line1: '2 Test Green',
              line2: null,
              city: 'Manchester',
              state: null,
              postal_code: 'M1 1AE',
              country: 'GB',
            },
          },
        },
      },
    },
  });
  const confirmed = await fetch(origin + '/api/stripe/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: config.stripeWebhookSecret }),
    },
    body: payload,
  });
  assert.equal(confirmed.status, 200);
  const ran = (await settleOrders(admin, payments, sendcloud)) as Record<string, number>;
  assert.ok(ran.labels_bought >= 1, JSON.stringify(ran));
  order = (await dbOrder())!;
  assert.deepEqual([order.status, Boolean(order.label_parcel)], ['paid', true]);

  step('the seller sees the label, what they will receive, and downloads a PDF');
  const sellerPage = await (await context()).newPage();
  pages.push(sellerPage);
  await signIn(sellerPage, seller);
  await sellerPage.locator('#orders-button').click();
  const sale = sellerPage.locator('#orders-sales .order-row');
  await sale.filter({ hasText: `Relofted has bought the postage label (${chosenName})` }).waitFor({ timeout: 30_000 });
  assert.match(await sale.innerText(), /You receive £20\.00 \(the item price; Relofted has paid the postage\)/);
  assert.match(await sale.innerText(), /Post to: Test Buyer, 2 Test Green, Manchester, M1 1AE/);
  assert.equal(await sale.getByPlaceholder('Carrier and tracking number').count(), 0, 'no tracking number to type');
  const link = sale.getByRole('link', { name: 'Download postage label' });
  await link.waitFor({ timeout: 30_000 });
  await snap(sellerPage, 'seller-label-ready');
  const [download] = await Promise.all([sellerPage.waitForEvent('download'), link.click()]);
  assert.equal(download.suggestedFilename(), 'relofted-postage-label.pdf');
  const saved = path.join(shots, 'label.pdf');
  await download.saveAs(saved);
  assert.equal(readFileSync(saved).subarray(0, 4).toString(), '%PDF', 'the download is a PDF');

  step('the seller marks it posted without typing; the buyer sees the service and the tracking number');
  await sale.getByRole('button', { name: 'I have posted it' }).click();
  await sale.filter({ hasText: 'Posted. You are paid after the buyer receives the item' }).waitFor();
  await snap(sellerPage, 'seller-posted');
  order = (await dbOrder())!;
  assert.deepEqual([order.status, order.tracking], ['dispatched', order.label_tracking]);
  await buyerPage.goto(origin);
  await buyerPage.locator('#orders-button').click();
  const purchase = buyerPage.locator('#orders-purchases .order-row');
  await purchase.filter({ hasText: `postage by ${chosenName}` }).waitFor({ timeout: 30_000 });
  assert.ok((await purchase.innerText()).includes(order.label_tracking), 'the buyer sees the tracking number');
  await snap(buyerPage, 'buyer-posted');

  console.log('\nPostage label browser check passed: choice, total, label, download and posting.');
} catch (error) {
  for (const page of pages) await snap(page, 'failure');
  console.log(
    'FAILED at:',
    stage,
    '\n ',
    error instanceof Error ? error.message.split('\n').slice(0, 8).join('\n  ') : error,
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.close();
  if (payoutRule) await admin.rpc('set_require_payouts', { p_required: true });
  const ids = users.map(user => user.id);
  if (ids.length) {
    const orders =
      (await admin.from('orders').select('id,payment_ref,funds,label_shipment').in('seller_id', ids)).data || [];
    for (const order of orders) {
      // The test label costs nothing; cancelling it keeps the carrier's test list tidy.
      if (order.label_shipment) await sendcloud.cancel(order.label_shipment).catch(() => {});
      if (order.payment_ref && ['held', 'release_due', 'refund_due'].includes(order.funds))
        await stripe.refunds.create({ payment_intent: order.payment_ref }).catch(() => {});
    }
    const orderIds = orders.map(order => order.id);
    if (orderIds.length) {
      for (const table of ['order_events', 'payment_events', 'order_addresses'])
        await admin.from(table).delete().in('order_id', orderIds);
      await admin.from('orders').delete().in('id', orderIds);
    }
    await admin.from('seller_addresses').delete().in('seller_id', ids);
    await admin.from('seller_accounts').delete().in('seller_id', ids);
    if (listing) await admin.from('listings').delete().eq('id', listing);
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    console.log(`Cleanup: removed ${orderIds.length} order(s), the test listing and ${ids.length} test accounts.`);
  }
}
