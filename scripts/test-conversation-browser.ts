// Three temporary members on the test site, so the messages and emails of a sale can be read as
// its members would see them: two people ask the seller about a club in the browser, the seller
// answers, and one of them buys it and takes the order through to the end.
// Saves a picture of each screen in artifacts/conversation-flow/, and writes every email the site
// queued for the three members to artifacts/conversation-flow/emails.txt. The members' addresses
// are made up, so no email is really sent. Stripe TEST keys only; removes everything it creates.
//   npm run test:conversation:browser
// CHECK_BASE=http://localhost:3000 runs it against a local `npm start` instead of the test site.
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { messageSender } from '../server/conversation-details.js';
import { renderEmail } from '../server/email.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const env = dotenv.parse(readFileSync('.env'));
const config = readConfig(env as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
const base = (process.env.CHECK_BASE || 'https://re-golf-development.onrender.com').replace(/\/$/, '');
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const cookie = { Cookie: 'relofted_preview=' + createHash('sha256').update(previewPassword).digest('hex') };
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const stripe = new Stripe(config.stripeSecretKey);
const shots = join('artifacts', 'conversation-flow');
mkdirSync(shots, { recursive: true });
type User = { id: string; name: string; email: string; password: string; token: string };
const users: User[] = [];
let stage = 'fixtures',
  shot = 0,
  payoutRule = false;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const pages: Page[] = [];
const snap = (page: Page, name: string) =>
  page.screenshot({ path: join(shots, `${String(++shot).padStart(2, '0')}-${name}.png`) }).catch(() => {});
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
/** Takes a real test-card payment and tells the test site about it the way Stripe would. */
async function pay(order: { id: string; total_pence: number }) {
  const checkout = (await admin.from('orders').select('checkout_ref').eq('id', order.id).single()).data!;
  const session = await stripe.checkout.sessions.retrieve(checkout.checkout_ref);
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
            name: 'Alex Buyer',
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
}
async function open(user: User) {
  const context = await browser!.newContext({
    httpCredentials: { username: 'preview', password: previewPassword },
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
  });
  const page = await context.newPage();
  pages.push(page);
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
  return page;
}
const history = (page: Page) => page.locator('#message-history');
async function send(page: Page, text: string) {
  await page.locator('#message-body').fill(text);
  await page.locator('#send-message').click();
  await history(page).getByText(text).waitFor();
}
/** Opens the Messages screen (or refreshes it) and the conversation for this listing that mentions `from`. */
async function openThread(page: Page, sees: string) {
  if (await page.locator('#messages-dialog[open]').count()) await page.locator('#refresh-messages').click();
  else await page.locator('#messages-button').click();
  const threads = page.locator('#conversation-list [data-thread]');
  await threads.first().waitFor();
  for (let i = 0; i < (await threads.count()); i++) {
    await threads.nth(i).click();
    if (
      await history(page)
        .getByText(sees)
        .waitFor({ timeout: 8000 })
        .then(
          () => true,
          () => false,
        )
    )
      return;
  }
  throw new Error('No conversation shows: ' + sees);
}
async function ordersScreen(page: Page, text: RegExp, name: string) {
  for (const dialog of ['#messages-dialog', '#listing-dialog'])
    if (await page.locator(dialog + '[open]').count()) await page.keyboard.press('Escape');
  if (!(await page.locator('#orders-dialog[open]').count())) await page.locator('#orders-button').click();
  for (let i = 0; i < 30; i++) {
    await page.locator('#orders-refresh').click();
    await page.waitForTimeout(1500);
    if (text.test(await page.locator('#orders-dialog').innerText())) return snap(page, name);
  }
  throw new Error('Orders screen never showed: ' + text);
}

try {
  // The temporary seller has no payout account, so the payout rule is off for the run (see test-orders-live.ts).
  payoutRule = !(await admin.rpc('set_require_payouts', { p_required: false })).error;
  for (const name of ['Sam Seller', 'Alex Buyer', 'Jo Asker']) {
    const email = `conversation-${name.split(' ')[1].toLowerCase()}-${randomUUID()}@example.com`,
      password = randomUUID() + 'Aa1!';
    const made = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: name + ' (test)' },
    });
    assert.ok(!made.error, made.error?.message);
    const login = await createClient(config.supabaseUrl, config.publishableKey, options).auth.signInWithPassword({
      email,
      password,
    });
    users.push({ id: made.data.user!.id, name, email, password, token: login.data.session!.access_token });
  }
  const [seller, buyer, asker] = users;
  const title = 'Test driver ' + randomUUID().slice(0, 6);
  const club = {
    private_seller: true,
    name: title,
    brand: 'Automated',
    category: 'Drivers',
    condition: 'Very good',
    price_pence: 12000,
    location: 'Leeds',
  };
  // A listing is refused until the seller confirms the item is genuine and not damaged (rule LIST-11).
  const unconfirmed = await api(seller, '/api/listings', club);
  assert.equal(unconfirmed.status, 409, JSON.stringify(unconfirmed.data));
  assert.match(unconfirmed.data.error, /genuine, not a replica/);
  const listed = await api(seller, '/api/listings', { ...club, genuine_undamaged: true });
  assert.equal(listed.status, 201, JSON.stringify(listed.data));
  const listing = listed.data.listing.id as string;
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const find = async (page: Page) => {
    await page.locator('#search-input').fill(title);
    await page.locator('.listing').filter({ hasText: title }).locator('[data-listing]').click();
    await page.locator('#message-seller').click();
    await page.locator('#thread-panel').waitFor();
  };

  step('Jo asks the seller a question from the listing');
  const askerPage = await open(asker);
  await find(askerPage);
  await snap(askerPage, 'asker-empty-conversation');
  await send(askerPage, 'Hi, is the headcover included? And would you take £100?');
  await snap(askerPage, 'asker-sent');

  step('Alex asks too');
  const buyerPage = await open(buyer);
  await find(buyerPage);
  await send(buyerPage, 'Hello. What flex is the shaft, and when could you post it?');

  step('the seller sees two conversations, each marked new, and answers both');
  const sellerPage = await open(seller);
  await sellerPage.locator('#messages-button').click();
  const rows = sellerPage.locator('#conversation-list [data-thread]');
  await rows.nth(1).waitFor();
  // Each row names the other member, so two enquiries about one club can be told apart.
  const jo = rows.filter({ hasText: 'Selling to Jo Asker (test)' });
  const alex = rows.filter({ hasText: 'Selling to Alex Buyer (test)' });
  assert.deepEqual([await jo.count(), await alex.count()], [1, 1]);
  assert.match(await jo.innerText(), /New message/);
  await snap(sellerPage, 'seller-inbox-two-new');
  await jo.click();
  await history(sellerPage).getByText('headcover').waitFor();
  // Opening a conversation clears its "New message" mark at once; the unopened one keeps its mark.
  await sellerPage.waitForFunction(() => document.querySelectorAll('#conversation-list .unread-marker').length === 1);
  assert.doesNotMatch(await jo.innerText(), /New message/);
  assert.match(await alex.innerText(), /New message/);
  // The server has recorded it as read too, so the mark does not come back when the list is loaded again.
  const stillUnread = await api(seller, '/api/conversations/unread');
  assert.equal(stillUnread.data.ids.length, 1, 'unread on the server: ' + JSON.stringify(stillUnread.data));
  // Messages are labelled with the other member's display name.
  assert.match(await history(sellerPage).innerText(), /Jo Asker \(test\) ·/);
  await send(sellerPage, 'Yes, the headcover comes with it. The price is firm, sorry.');
  await snap(sellerPage, 'seller-answers-asker');
  await openThread(sellerPage, 'What flex');
  await send(sellerPage, 'Stiff flex. I can post it tomorrow by tracked delivery.');
  await snap(sellerPage, 'seller-answers-buyer');

  step('each asker sees only their own conversation, with the answer');
  await openThread(askerPage, 'price is firm');
  assert.equal(await askerPage.locator('#conversation-list [data-thread]').count(), 1);
  assert.ok(!(await history(askerPage).innerText()).includes('Stiff flex'));
  await snap(askerPage, 'asker-reads-answer');
  await openThread(buyerPage, 'Stiff flex');
  await send(buyerPage, 'Great, buying it now.');
  await snap(buyerPage, 'buyer-reads-answer');

  step('Alex buys it; the order is paid');
  const reserved = await api(buyer, '/api/orders', {
    listing_id: listing,
    request_id: randomUUID(),
    protection_start: true,
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.data));
  const order = reserved.data.order as { id: string; total_pence: number };
  await pay(order);
  await ordersScreen(buyerPage, /Paid\. Relofted is holding your payment/, 'buyer-order-paid');
  await ordersScreen(sellerPage, /Post to: Alex Buyer/, 'seller-order-to-post');

  step('Jo, who did not buy, can still read the conversation about a club that has sold');
  await openThread(askerPage, 'price is firm');
  await askerPage.locator('#thread-listing-state').filter({ hasText: 'This club has sold.' }).waitFor();
  await snap(askerPage, 'asker-after-sale');

  step('the seller posts it; Alex confirms it arrived and releases the payment');
  const act = async (user: User, action: string, body: unknown = {}) => {
    const done = await api(user, `/api/orders/${order.id}/${action}`, body);
    assert.equal(done.status, 200, action + ': ' + JSON.stringify(done.data));
  };
  await act(seller, 'dispatch', { text: 'Royal Mail AB123456789GB' });
  await ordersScreen(buyerPage, /Tracking: Royal Mail AB123456789GB/, 'buyer-order-posted');
  await act(buyer, 'confirm_delivery');
  await ordersScreen(buyerPage, /the seller is paid on/, 'buyer-order-delivered');
  await act(buyer, 'accept');
  await ordersScreen(buyerPage, /Complete\. Thank you for buying on Relofted\./, 'buyer-order-complete');
  await ordersScreen(sellerPage, /Set up payouts above to receive your payment/, 'seller-order-complete');

  step('every email the site queued for the three members');
  const queued =
    (
      await admin
        .from('email_outbox')
        .select('user_id,template,data,created_at')
        .in(
          'user_id',
          users.map(user => user.id),
        )
        .order('id')
    ).data || [];
  const rendered = [];
  for (const row of queued) {
    // As the server does when it sends: a new-message email names who wrote.
    const data =
      row.template === 'new_message'
        ? { ...row.data, from_name: await messageSender(admin, row.data.conversation_id, row.user_id) }
        : row.data;
    rendered.push({ ...row, email: renderEmail(row.template, data, base) });
  }
  const text = rendered
    .map(row => {
      const email = row.email;
      const to = users.find(user => user.id === row.user_id)!.name;
      return `TO: ${to}   (${row.template})\nSUBJECT: ${email?.subject}\n\n${email?.text}\n`;
    })
    .join('\n' + '-'.repeat(72) + '\n');
  writeFileSync(join(shots, 'emails.txt'), text);

  step('the link in a new-message email opens that conversation');
  const fromJo = rendered.find(row => row.user_id === seller.id && /from Jo Asker/.test(row.email?.subject || ''));
  assert.ok(fromJo, 'the seller has an email naming Jo: ' + rendered.map(row => row.email?.subject).join(' | '));
  const link = /https?:\/\/\S+\?conversation=[0-9a-f-]{36}/.exec(fromJo.email!.text)?.[0];
  assert.ok(link, 'the email links to the conversation: ' + fromJo.email!.text);
  await sellerPage.goto(link);
  await history(sellerPage).getByText('is the headcover included').waitFor({ timeout: 60_000 });
  assert.match(await sellerPage.locator('#thread-title').innerText(), /Jo Asker \(test\)/);
  await snap(sellerPage, 'seller-opens-email-link');

  step('a member who is signed out is asked to sign in, and then lands in the conversation');
  const signedOut = await (
    await browser.newContext({
      httpCredentials: { username: 'preview', password: previewPassword },
      viewport: { width: 1280, height: 900 },
      locale: 'en-GB',
    })
  ).newPage();
  pages.push(signedOut);
  // The site allows one address 120 requests a minute, and this whole run comes from one address.
  await signedOut.waitForTimeout(61_000);
  await signedOut.goto(link);
  await signedOut.locator('#auth-dialog[open]').waitFor({ timeout: 120_000 });
  await signedOut.locator('#auth-email').fill(seller.email);
  await signedOut.locator('#auth-password').fill(seller.password);
  await signedOut.locator('#auth-submit').click();
  await history(signedOut).getByText('is the headcover included').waitFor({ timeout: 60_000 });
  // A link that is not a conversation's opens nothing.
  await signedOut.goto(base + '/?conversation=not-a-conversation');
  await signedOut.locator('#connection-status').filter({ hasText: 'Payments are in test mode' }).waitFor();
  assert.equal(await signedOut.locator('#messages-dialog[open]').count(), 0);
  console.log(`   ${queued.length} emails: ${queued.map(row => row.template).join(', ')}`);
  console.log(`\nConversation run passed. Pictures and emails are in ${shots}.`);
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
    console.log(
      `Cleanup: removed ${orderIds.length} order(s), ${threads.length} conversation(s), the test listing and ${ids.length} test accounts.`,
    );
  }
}
