// Browser click-through of settling a reported problem with a tracked return, on the Render
// preview. The order is set up through the API (payment as in test-orders-live.ts); the return
// itself is done by clicking as the seller and the buyer in headless Edge.
// Stripe TEST keys and disposable accounts only; removes its fixtures.
//   npx tsx scripts/test-returns-browser.ts
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright';
import Stripe from 'stripe';
import sharp from 'sharp';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const env = dotenv.parse(readFileSync('.env'));
const config = readConfig(env as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
// CHECK_BASE=http://localhost:3000 runs it against a local `npm start` instead of the preview.
const base = (process.env.CHECK_BASE || 'https://re-golf-development.onrender.com').replace(/\/$/, '');
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const cookie = { Cookie: 'relofted_preview=' + createHash('sha256').update(previewPassword).digest('hex') };
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const stripe = new Stripe(config.stripeSecretKey);
const shots = 'artifacts/returns-flow/';
const returnAddress = 'Sam Seller, 1 Fairway Road, Leeds, LS1 1AA';
type User = { id: string; email: string; password: string; token: string };
const users: User[] = [];
let stage = 'fixtures',
  shot = 0,
  payoutRule = false;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const pages: Page[] = [];
const issueFiles: string[] = [];
const snap = (page: Page, name: string) =>
  page.screenshot({ path: `${shots}${String(++shot).padStart(2, '0')}-${name}.png`, fullPage: true }).catch(() => {});
const step = (name: string) => {
  stage = name;
  console.log('…', name);
};
async function api(user: User, path: string, body?: unknown) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...cookie, Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}
const dbOrder = async (id: string) => (await admin.from('orders').select('*').eq('id', id).single()).data!;
async function until(what: string, done: () => Promise<boolean>, seconds = 90) {
  for (let i = 0; i < seconds / 2; i++) {
    if (await done()) return;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Timed out waiting for ' + what);
}
/** Takes a real test-card payment and tells the preview about it the way Stripe would. */
async function pay(order: { id: string; total_pence: number }) {
  const session = await stripe.checkout.sessions.retrieve((await dbOrder(order.id)).checkout_ref);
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
  const response = await fetch(base + '/api/stripe/webhook', {
    method: 'POST',
    headers: {
      ...cookie,
      'Content-Type': 'application/json',
      'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: config.stripeWebhookSecret }),
    },
    body: payload,
  });
  assert.equal(response.status, 200);
  return intent.id;
}
async function signIn(page: Page, user: User) {
  await page.goto(base);
  await page
    .locator('#connection-status')
    .filter({ hasText: 'Payments are in test mode' })
    .waitFor({ timeout: 120_000 });
  await page.locator('#account-button').click();
  await page.locator('#auth-email').fill(user.email);
  await page.locator('#auth-password').fill(user.password);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
  await page.locator('#orders-button').click();
}
const refresh = (page: Page, text: RegExp) =>
  until('orders screen: ' + text, async () => {
    await page.locator('#orders-refresh').click();
    await page.waitForTimeout(1500);
    return text.test(await page.locator('#orders-dialog').innerText());
  });

try {
  // Sellers here have no payout account, so the payout rule is off for the run (see test-orders-live.ts).
  payoutRule = !(await admin.rpc('set_require_payouts', { p_required: false })).error;
  for (const name of ['seller', 'buyer', 'outsider']) {
    const email = `returns-browser-${name}-${randomUUID()}@example.com`,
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
  const [seller, buyer, outsider] = users;
  const listed = await api(seller, '/api/listings', {
    private_seller: true,
    genuine_undamaged: true,
    name: 'Return test putter ' + randomUUID().slice(0, 6),
    brand: 'Automated',
    category: 'Putters',
    condition: 'Good',
    price_pence: 1000,
    location: 'Test',
  });
  assert.equal(listed.status, 201, JSON.stringify(listed.data));
  // A conversation from before the sale, with a message the buyer has not read.
  const thread = await api(buyer, '/api/conversations', { listing_id: listed.data.listing.id });
  assert.ok([200, 201].includes(thread.status), JSON.stringify(thread.data));
  const sent = await api(seller, `/api/conversations/${thread.data.conversation.id}/messages`, {
    body: 'It is still available.',
    client_id: randomUUID(),
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const reserved = await api(buyer, '/api/orders', {
    listing_id: listed.data.listing.id,
    request_id: randomUUID(),
    protection_start: true,
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.data));
  const order = reserved.data.order as { id: string; total_pence: number };
  const intent = await pay(order);
  const posted = await api(seller, `/api/orders/${order.id}/dispatch`, { text: 'Royal Mail AB123456789GB' });
  assert.equal(posted.status, 200, JSON.stringify(posted.data));
  const reported = await api(buyer, `/api/orders/${order.id}/report_issue`, { text: 'Shaft is cracked' });
  assert.equal(reported.status, 200, JSON.stringify(reported.data));
  // A second sale with a problem, settled with a partial refund.
  const listed2 = await api(seller, '/api/listings', {
    private_seller: true,
    genuine_undamaged: true,
    name: 'Partial test driver ' + randomUUID().slice(0, 6),
    brand: 'Automated',
    category: 'Drivers',
    condition: 'Good',
    price_pence: 1000,
    location: 'Test',
  });
  assert.equal(listed2.status, 201, JSON.stringify(listed2.data));
  const reserved2 = await api(buyer, '/api/orders', {
    listing_id: listed2.data.listing.id,
    request_id: randomUUID(),
    protection_start: true,
  });
  assert.equal(reserved2.status, 201, JSON.stringify(reserved2.data));
  const partial = reserved2.data.order as { id: string; total_pence: number };
  const partialIntent = await pay(partial);
  assert.equal(
    (await api(seller, `/api/orders/${partial.id}/dispatch`, { text: 'Royal Mail AB987654321GB' })).status,
    200,
  );
  assert.equal((await api(buyer, `/api/orders/${partial.id}/report_issue`, { text: 'Grip is worn' })).status, 200);

  // Problem photos and unread messages arrive with migration 20261119100000; checked when it is applied.
  const extras = Boolean((await api(buyer, '/api/orders')).data.issuePhotosEnabled);
  if (!extras) console.log('NOTE problem photos and unread messages are not in this database yet');

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const open = async (user: User) => {
    const context = await browser!.newContext({
      httpCredentials: { username: 'preview', password: previewPassword },
      viewport: { width: 1280, height: 900 },
      locale: 'en-GB',
    });
    const page = await context.newPage();
    pages.push(page);
    page.on('dialog', dialog => dialog.accept());
    await signIn(page, user);
    return page;
  };

  step('seller offers a partial refund; the buyer declines, then accepts a new offer');
  const sellerPage = await open(seller);
  const buyerPage = await open(buyer);
  const partialSale = sellerPage.locator('#orders-sales .order-row').filter({ hasText: 'Partial test driver' });
  const partialBuy = buyerPage.locator('#orders-purchases .order-row').filter({ hasText: 'Partial test driver' });
  await partialSale.filter({ hasText: 'The buyer reported a problem' }).waitFor();
  const offerButton = partialSale.getByRole('button', { name: 'Offer a partial refund' });
  const amount = partialSale.getByLabel('Partial refund amount in pounds');
  await offerButton.click(); // reveals the amount box
  await amount.fill('10');
  await offerButton.click(); // the whole item price is refused: that is a full refund
  await sellerPage.locator('#orders-status').filter({ hasText: 'refund in full' }).waitFor();
  assert.equal((await dbOrder(partial.id)).partial_offer_pence, null);
  await amount.fill('3');
  await offerButton.click();
  await partialSale.filter({ hasText: 'You offered a partial refund of £3.00' }).waitFor();
  await snap(sellerPage, 'seller-partial-offered');
  await refresh(buyerPage, /The seller has offered a partial refund/);
  await snap(buyerPage, 'buyer-partial-offer');
  await partialBuy.getByRole('button', { name: 'Decline the offer' }).click();
  await partialBuy.filter({ hasText: 'The seller can refund you in full, offer a partial refund' }).waitFor();
  assert.equal(await partialBuy.getByRole('button', { name: /^Accept £/ }).count(), 0);
  assert.equal((await dbOrder(partial.id)).partial_offer_pence, null);
  await refresh(sellerPage, /The buyer reported a problem/);
  await offerButton.click();
  await amount.fill('4.50');
  await offerButton.click();
  await partialSale.filter({ hasText: 'You offered a partial refund of £4.50' }).waitFor();
  const fee = (await dbOrder(partial.id)).fee_pence as number;
  const back = 450 + Math.round((fee * 450) / 1000);
  const pounds = '£' + (back / 100).toFixed(2);
  await refresh(buyerPage, new RegExp(`get ${pounds.replace('.', '\\.')} back`));
  await partialBuy.getByRole('button', { name: `Accept ${pounds} and keep the item` }).click();
  await partialBuy.filter({ hasText: `agreed a partial refund of ${pounds}` }).waitFor();
  await snap(buyerPage, 'buyer-partial-accepted');
  const agreed = await dbOrder(partial.id);
  assert.deepEqual(
    [agreed.status, agreed.funds, agreed.partial_item_pence, agreed.partial_refund_pence, agreed.partial_offer_pence],
    ['completed', 'release_due', 450, back, null],
  );
  await refresh(sellerPage, /partial refund £4\.50/);
  await snap(sellerPage, 'seller-partial-accepted');

  step('seller sees the problem and asks for the item back');
  const sale = sellerPage.locator('#orders-sales .order-row').filter({ hasText: 'Return test putter' });
  await sale.filter({ hasText: 'The buyer reported a problem' }).waitFor();
  assert.match(await sale.innerText(), /Shaft is cracked/);
  await snap(sellerPage, 'seller-problem');
  const askBack = sale.getByRole('button', { name: 'Ask for the item back' });
  await askBack.click(); // reveals the address box
  await askBack.click(); // refused without an address
  await sellerPage.locator('#orders-status').filter({ hasText: 'first' }).waitFor();
  assert.equal((await dbOrder(order.id)).return_by, null, 'no address, no return request');
  await sale.getByPlaceholder('Name and full address to send it back to').fill(returnAddress);
  await askBack.click();
  await sale.filter({ hasText: 'You asked for the item back' }).waitFor();
  await snap(sellerPage, 'seller-asked');
  assert.equal(await askBack.count(), 0);

  step('seller pays for the return by adding a prepaid label');
  const labelBytes = await sharp({ create: { width: 400, height: 600, channels: 3, background: '#ffffff' } })
    .png()
    .toBuffer();
  await sale
    .locator('label', { hasText: 'add a prepaid return label' })
    .locator('input')
    .setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: labelBytes });
  await sellerPage.locator('#orders-status').filter({ hasText: 'Return label added' }).waitFor({ timeout: 60_000 });
  await sale.filter({ hasText: 'added a prepaid return label' }).waitFor();
  await snap(sellerPage, 'seller-label-added');
  const labelCall = (user: User | null, body?: Buffer | string) =>
    fetch(`${base}/api/orders/${order.id}/return-label`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...cookie,
        ...(user ? { Authorization: 'Bearer ' + user.token } : {}),
        'Content-Type': 'application/octet-stream',
      },
      body,
    });
  assert.equal((await labelCall(seller, 'not a label')).status, 400, 'only PDF, PNG or JPEG');
  assert.equal((await labelCall(outsider)).status, 404, 'a stranger cannot fetch the label');
  assert.equal((await labelCall(null)).status, 401);
  const byBuyer = (await labelCall(buyer, labelBytes)).status;
  assert.ok([403, 404, 409].includes(byBuyer), 'the buyer cannot add a label: ' + byBuyer);

  step('buyer sees the return address and deadline, and marks it posted with tracking');
  const purchase = buyerPage.locator('#orders-purchases .order-row').filter({ hasText: 'Return test putter' });
  await refresh(buyerPage, /The seller has asked for the item back and paid for the return/);
  const asked = await purchase.innerText();
  assert.ok(asked.includes(returnAddress), 'return address shown to the buyer: ' + asked);
  const labelLink = purchase.getByRole('link', { name: 'Download prepaid return label' });
  await labelLink.waitFor();
  const [download] = await Promise.all([buyerPage.waitForEvent('download'), labelLink.click()]);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  assert.ok(Buffer.concat(chunks).equals(labelBytes), 'the buyer downloads the label the seller added');
  await snap(buyerPage, 'buyer-asked');
  if (extras) {
    step('the buyer has an unread message, adds a photo of the problem, and the seller can see it');
    await buyerPage.locator('#messages-button').filter({ hasText: 'Messages (1)' }).waitFor();
    const picture = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#8a5a2b' } })
      .jpeg()
      .toBuffer();
    await purchase
      .locator('.issue-photo-add input')
      .setInputFiles({ name: 'cracked-shaft.jpg', mimeType: 'image/jpeg', buffer: picture });
    await buyerPage.locator('#orders-status').filter({ hasText: 'Photo added' }).waitFor({ timeout: 60_000 });
    await purchase.locator('.issue-photos img[src^="blob:"]').waitFor();
    await snap(buyerPage, 'buyer-photo');
    await refresh(sellerPage, /You asked for the item back/);
    await sale.locator('.issue-photos img[src^="blob:"]').waitFor();
    await snap(sellerPage, 'seller-sees-photo');
    const photos = (await api(seller, '/api/orders')).data.issuePhotos as { id: string; uploader_id: string }[];
    assert.deepEqual(
      photos.map(photo => photo.uploader_id),
      [buyer.id],
    );
    issueFiles.push(`issues/${order.id}/${photos[0].id}.webp`);
    // Someone who is not part of the order cannot fetch it, with or without signing in.
    for (const stranger of [outsider, null]) {
      const response = await fetch(`${base}/api/orders/${order.id}/issue-photos/${photos[0].id}`, {
        headers: { ...cookie, ...(stranger ? { Authorization: 'Bearer ' + stranger.token } : {}) },
      });
      assert.equal(response.status, stranger ? 404 : 401);
    }
    // Reading the conversation clears the unread count.
    await buyerPage.locator('#orders-dialog [data-close-dialog]').first().click();
    await buyerPage.locator('#messages-button').click();
    await buyerPage.locator('#conversation-list button.unread').click();
    await buyerPage.locator('#message-history li').first().waitFor();
    await buyerPage.locator('#messages-dialog [data-close-dialog]').first().click();
    await buyerPage
      .locator('#messages-button')
      .filter({ hasText: /^Messages$/ })
      .waitFor();
    await buyerPage.locator('#orders-button').click();
    await purchase.filter({ hasText: 'The seller has asked for the item back' }).waitFor();
  }
  const postedBack = purchase.getByRole('button', { name: 'I have posted it back' });
  await postedBack.click(); // refused without tracking
  await buyerPage.locator('#orders-status').filter({ hasText: 'first' }).waitFor();
  assert.equal((await dbOrder(order.id)).return_posted_at, null, 'tracking is required');
  await purchase.getByPlaceholder('Carrier and tracking number').fill('Evri H00ABC123456');
  await postedBack.click();
  await purchase.filter({ hasText: 'You have posted the item back' }).waitFor();
  await snap(buyerPage, 'buyer-posted');
  assert.equal(await purchase.getByRole('button', { name: /Withdraw/ }).count(), 0);

  step('seller confirms it is back; the buyer is refunded in full through Stripe');
  await refresh(sellerPage, /The buyer has posted the item back/);
  assert.match(await sale.innerText(), /Evri H00ABC123456/);
  // A recognised carrier becomes a link to its tracking page.
  assert.equal(
    await sale.getByRole('link', { name: 'Track parcel' }).last().getAttribute('href'),
    'https://www.evri.com/track/parcel/H00ABC123456',
  );
  await snap(sellerPage, 'seller-return-posted');
  await sale.getByRole('button', { name: 'Item received back: refund the buyer' }).click();
  await sale.filter({ hasText: /Cancelled\. The buyer (is being|was) refunded/ }).waitFor();
  await snap(sellerPage, 'seller-refunded');
  await until('the Stripe refund', async () => (await dbOrder(order.id)).funds === 'refunded', 360); // settlement runs every five minutes
  const after = await dbOrder(order.id);
  assert.deepEqual([after.status, after.return_address], ['cancelled', null]);
  assert.deepEqual(
    (await stripe.refunds.list({ payment_intent: intent })).data.map(refund => refund.amount),
    [order.total_pence],
  );
  await refresh(buyerPage, /Cancelled and refunded in full/);
  await snap(buyerPage, 'buyer-refunded');
  assert.equal(
    (await admin.from('order_return_labels').select('order_id').eq('order_id', order.id)).data?.length,
    0,
    'the label is deleted once the problem is settled',
  );

  step('the partial refund is made through Stripe before the seller is paid');
  await until('the partial refund', async () => Boolean((await dbOrder(partial.id)).partial_refund_ref), 360);
  assert.deepEqual(
    (await stripe.refunds.list({ payment_intent: partialIntent })).data.map(refund => refund.amount),
    [back],
  );
  const settled = await dbOrder(partial.id);
  assert.ok(['release_due', 'released'].includes(settled.funds), 'seller still to be paid: ' + settled.funds);
  await refresh(buyerPage, new RegExp(`agreed a partial refund of ${pounds.replace('.', '\\.')}`));
  console.log(`\nReturn with prepaid label, and partial refund, passed in the browser. Screenshots: ${shots}`);
} catch (error) {
  for (const page of pages) await snap(page, 'failure');
  console.log(
    '\nFAILED at:',
    stage,
    '\n ',
    error instanceof Error ? error.message.split('\n').slice(0, 8).join('\n  ') : error,
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (issueFiles.length) await admin.storage.from('listing-photos').remove(issueFiles);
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
    await admin.from('email_outbox').delete().in('user_id', ids);
    const threads = ((await admin.from('conversations').select('id').in('seller_id', ids)).data || []).map(
      row => row.id as string,
    );
    if (threads.length) {
      await admin.from('messages').delete().in('conversation_id', threads);
      await admin.from('conversations').delete().in('id', threads);
    }
    await admin.from('listings').delete().in('seller_id', ids);
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    console.log(`Cleanup: removed ${orderIds.length} order(s), the test listing and ${ids.length} test accounts.`);
  }
}
