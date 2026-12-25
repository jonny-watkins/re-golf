// Browser check of the postage groundwork on the Render preview: the parcel size on the listing
// form follows the category, and a seller saves a private sending address on the Orders screen.
// Disposable account only; removes everything it created.
//   npx tsx scripts/test-postage-browser.ts
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const env = dotenv.parse(readFileSync('.env'));
const config = readConfig(env as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
const base = (process.env.CHECK_BASE || 'https://re-golf-development.onrender.com').replace(/\/$/, '');
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const admin = createClient(config.supabaseUrl, config.secretKey, { auth: { persistSession: false } });
const shots = 'artifacts/postage/';
let userId: string | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  const email = `postage-browser-${randomUUID()}@example.com`,
    password = randomUUID() + 'Aa1!';
  const made = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: 'Browser test seller' },
  });
  assert.ok(!made.error, made.error?.message);
  userId = made.data.user!.id;

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({
    httpCredentials: { username: 'preview', password: previewPassword },
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
  });
  const page = await context.newPage();
  await page.goto(base);
  await page
    .locator('#connection-status')
    .filter({ hasText: 'Payments are in test mode' })
    .waitFor({ timeout: 120_000 });
  await page.locator('#account-button').click();
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });

  console.log('… parcel size follows the category until the seller picks one');
  await page
    .getByRole('button', { name: /Sell a club/ })
    .first()
    .click();
  const parcel = page.locator('#club-parcel');
  assert.equal(await parcel.locator('option').count(), 4);
  await page.locator('#club-category').selectOption('Drivers');
  assert.equal(await parcel.inputValue(), 'long');
  await page.locator('#club-category').selectOption('Balls');
  assert.equal(await parcel.inputValue(), 'small');
  await page.locator('#club-category').selectOption('Putters');
  assert.equal(await parcel.inputValue(), 'club');
  await parcel.selectOption('long');
  await page.locator('#club-category').selectOption('Irons');
  assert.equal(await parcel.inputValue(), 'long', 'a size the seller picked is kept');
  await page.locator('#sell-dialog').screenshot({ path: shots + '1-listing-form.png' });

  console.log('… the listing saves with the chosen size');
  await page.locator('#club-brand').fill('Automated');
  await page.locator('#club-name').fill('Postage test iron ' + randomUUID().slice(0, 6));
  await page.locator('#club-price').fill('25');
  await page.locator('#club-location').fill('Leeds');
  await page.locator('#private-seller').check();
  await page.locator('#genuine-undamaged').check();
  await page.locator('#sell-form [type=submit]').click();
  await page.locator('#sell-dialog').waitFor({ state: 'hidden', timeout: 30_000 });
  const saved = await admin.from('listings').select('parcel_size').eq('seller_id', userId).single();
  assert.equal(saved.data?.parcel_size, 'long');

  console.log('… the seller adds a private sending address on the Orders screen');
  await page.locator('#orders-button').click();
  await page.getByRole('button', { name: 'Add sending address' }).click();
  await page.locator('#sending-name').fill('Sam Seller');
  await page.locator('#sending-line1').fill('1 Fairway Road');
  await page.locator('#sending-city').fill('Leeds');
  await page.locator('#sending-postcode').fill('ls14ap');
  await page.locator('#sending-form [type=submit]').click();
  await page
    .locator('#orders-sending')
    .filter({ hasText: 'Sending address: Sam Seller, 1 Fairway Road, Leeds, LS1 4AP' })
    .waitFor();
  await page.locator('#orders-dialog').screenshot({ path: shots + '2-sending-address.png' });
  const address = await admin.from('seller_addresses').select('postcode').eq('seller_id', userId).single();
  assert.equal(address.data?.postcode, 'LS1 4AP');
  console.log(`\nPostage groundwork passed in the browser. Screenshots: ${shots}`);
} catch (error) {
  console.log('\nFAILED:', error instanceof Error ? error.message.split('\n').slice(0, 6).join('\n  ') : error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (userId) {
    await admin.from('seller_addresses').delete().eq('seller_id', userId);
    const listings = ((await admin.from('listings').select('id').eq('seller_id', userId)).data || []).map(r => r.id);
    if (listings.length) await admin.from('listing_photos').delete().in('listing_id', listings);
    await admin.from('listings').delete().eq('seller_id', userId);
    await admin.auth.admin.deleteUser(userId);
    console.log('Cleanup: removed the test listing, address and account.');
  }
}
