// Accessibility and slow-connection check of the built site, in headless Edge.
//   1. Automated accessibility rules (axe-core, WCAG 2.1 A and AA plus best practice) on each
//      screen: names and labels a screen reader needs, colour contrast, headings, landmarks.
//   2. Keyboard only: every stop of the Tab key shows where the focus is; windows open with
//      Enter, keep the focus inside, close with Escape and hand the focus back.
//   3. A slow mobile connection: how much is downloaded and how long the page takes to appear.
// The signed-in screens use one disposable account in the development database, removed at the
// end. Like the other hosted checks it refuses any other database.
//   npm run build && npm start            (then, in another window)
//   npm run test:a11y:browser             (checks http://localhost:3000)
//   npm run test:a11y:browser -- https://re-golf-development.onrender.com
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { assertDevelopmentOnly } from './dev-guard.js';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const config = readConfig(dotenv.parse(readFileSync('.env')) as NodeJS.ProcessEnv);
assertDevelopmentOnly(config);
const previewPassword =
  base.includes('onrender.com') && existsSync('.env.render-preview')
    ? dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD
    : '';
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(config.supabaseUrl, config.secretKey, options);
const axeSource = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
/** Slow mobile data: about 400 kilobits a second each way, with a 400 ms delay on every request. */
const slow = { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 };
/** The most the first visit may download on a slow connection, compressed, in kilobytes. */
const firstVisitBudgetKb = 200;

const problems: string[] = [];
const notes: string[] = [];
let userId = '';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const newContext = (): Promise<BrowserContext> =>
  browser.newContext({
    ...(previewPassword ? { httpCredentials: { username: 'preview', password: previewPassword } } : {}),
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
    // Lets the check add the axe-core rules to the page; the site's own policy is checked by test:csp:browser.
    bypassCSP: true,
  });

/** Runs the automated accessibility rules on the page as it stands and records anything they find. */
async function audit(page: Page, screen: string) {
  await page.evaluate(axeSource);
  const found = await page.evaluate(async () => {
    const result = await (window as any).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    return result.violations.map((violation: any) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.slice(0, 4).map((node: any) => ({
        target: node.target.join(' '),
        detail: (node.any[0]?.message || node.all[0]?.message || node.none[0]?.message || '').slice(0, 160),
      })),
      count: violation.nodes.length,
    }));
  });
  for (const violation of found)
    problems.push(
      `${screen}: ${violation.help} [${violation.id}, ${violation.impact}, ${violation.count} place(s)]\n` +
        violation.nodes.map((node: any) => `      ${node.target} — ${node.detail}`).join('\n'),
    );
  console.log(`… ${screen}: ${found.length ? found.length + ' kind(s) of problem' : 'no problems found'}`);
}

/** Describes the element that has the keyboard focus, and whether a focus mark is drawn around it. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const style = getComputedStyle(el);
    const ring = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
    const label = (el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).placeholder || el.id || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
    return {
      what: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${label}"`,
      ring,
      dialog: el.closest('dialog')?.id || '',
    };
  });

/** Tabs through the page (or the open window) and records any stop with no visible focus mark. */
async function tabThrough(page: Page, screen: string, stops: number) {
  const seen: string[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    const at = await focused(page);
    if (!at) continue;
    if (seen.includes(at.what)) break;
    seen.push(at.what);
    if (!at.ring) problems.push(`${screen}: no visible focus mark on ${at.what} when reached with the Tab key`);
  }
  return seen;
}

/** Opens a window from the keyboard and checks it keeps the focus, closes with Escape and hands the focus back. */
async function keyboardWindow(page: Page, screen: string, opener: string, dialog: string) {
  await page.locator(opener).first().focus();
  const before = (await focused(page))?.what;
  await page.keyboard.press('Enter');
  await page.locator(`${dialog}[open]`).waitFor({ timeout: 10_000 });
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const at = await focused(page);
    if (at && at.dialog !== dialog.slice(1)) {
      problems.push(`${screen}: the Tab key left the open window and reached ${at.what}`);
      break;
    }
    if (at && !at.ring) problems.push(`${screen}: no visible focus mark on ${at.what} when reached with the Tab key`);
  }
  await page.keyboard.press('Escape');
  await page
    .locator(`${dialog}[open]`)
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  if (await page.locator(`${dialog}[open]`).count()) problems.push(`${screen}: Escape did not close the window`);
  const after = (await focused(page))?.what;
  if (after !== before)
    problems.push(`${screen}: after closing, the focus went to ${after} instead of back to ${before}`);
  console.log(`… ${screen}: opened, tabbed through and closed from the keyboard`);
}

async function ready(page: Page) {
  await page.goto(base, { waitUntil: 'networkidle', timeout: 120_000 });
  await page.locator('#connection-status').filter({ hasNotText: 'Loading' }).waitFor({ timeout: 120_000 });
}

try {
  // 1 and 2, signed out.
  const visitor = await newContext();
  let page = await visitor.newPage();
  await ready(page);
  await audit(page, 'Home page');
  const stops = await tabThrough(page, 'Home page', 60);
  if (!/skip/i.test(stops[0] || ''))
    problems.push(`Home page: the first Tab stop is ${stops[0]}, not a "Skip to the listings" link`);
  await page.getByRole('button', { name: 'View examples' }).click();
  await page.locator('.listing [data-listing]').first().waitFor();
  await audit(page, 'Home page, example listings');
  await keyboardWindow(page, 'Listing window', '.listing [data-listing]', '#listing-dialog');
  await page.locator('.listing [data-listing]').first().click();
  await page.locator('#listing-dialog[open]').waitFor();
  await audit(page, 'Listing window');
  await page.keyboard.press('Escape');
  await keyboardWindow(page, 'Sign-in window', '#account-button', '#auth-dialog');
  await page.locator('#account-button').click();
  await audit(page, 'Sign-in window');
  await page.locator('[data-auth-mode="signup"]').click();
  await audit(page, 'Create-account window');
  await page.close();
  for (const [path, name] of [
    ['/terms.html', 'Terms page'],
    ['/privacy.html', 'Privacy page'],
    ['/buyer-protection.html', 'How it works page'],
  ]) {
    page = await visitor.newPage();
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await audit(page, name);
    await tabThrough(page, name, 15);
    await page.close();
  }
  // A phone-sized screen, where the layout changes.
  page = await visitor.newPage();
  await page.setViewportSize({ width: 390, height: 800 });
  await ready(page);
  await audit(page, 'Home page on a phone');
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (sideways > 1) problems.push(`Home page on a phone: the page is ${sideways}px wider than the screen`);
  await page.close();
  await visitor.close();

  // 1 and 2, signed in: the windows for selling, messages, orders and the account.
  const email = `a11y-check-${randomUUID()}@example.com`,
    password = randomUUID() + 'Aa1!';
  const made = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: 'Accessibility check' },
  });
  assert.ok(!made.error, made.error?.message);
  userId = made.data.user!.id;
  const member = await newContext();
  page = await member.newPage();
  await ready(page);
  await page.locator('#account-button').click();
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
  await page.waitForTimeout(1500);
  await audit(page, 'Home page, signed in');
  for (const [opener, dialog, name] of [
    ['[data-open-sell]', '#sell-dialog', 'Sell window'],
    ['#messages-button', '#messages-dialog', 'Messages window'],
    ['#orders-button', '#orders-dialog', 'Orders window'],
    ['#account-button', '#auth-dialog', 'Account window'],
  ]) {
    await page.locator(opener).first().click();
    await page.locator(`${dialog}[open]`).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    await audit(page, name);
    await page.keyboard.press('Escape');
    await keyboardWindow(page, name, opener, dialog);
  }
  await member.close();

  // 3. A slow connection: first visit with nothing saved, then a second visit.
  const mobile = await newContext();
  page = await mobile.newPage();
  const session = await mobile.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', slow);
  let bytes = 0;
  const sizes = new Map<string, { url: string; encoding: string; cache: string; bytes: number }>();
  session.on('Network.responseReceived', event =>
    sizes.set(event.requestId, {
      url: new URL(event.response.url).pathname,
      encoding: String(event.response.headers['content-encoding'] || event.response.headers['Content-Encoding'] || ''),
      cache: String(event.response.headers['cache-control'] || event.response.headers['Cache-Control'] || ''),
      bytes: 0,
    }),
  );
  session.on('Network.loadingFinished', event => {
    bytes += event.encodedDataLength;
    const entry = sizes.get(event.requestId);
    if (entry) entry.bytes = event.encodedDataLength;
  });
  const started = Date.now();
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const paint = await page.evaluate(
    () =>
      new Promise<number>(resolve => {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) if (entry.name === 'first-contentful-paint') resolve(entry.startTime);
        }).observe({ type: 'paint', buffered: true });
        setTimeout(() => resolve(-1), 60_000);
      }),
  );
  await page.locator('#connection-status').filter({ hasNotText: 'Loading' }).waitFor({ timeout: 180_000 });
  const usable = Date.now() - started;
  await page.waitForLoadState('networkidle');
  const firstVisit = bytes;
  const files = [...sizes.values()].filter(file => file.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  notes.push(
    `Slow connection, first visit: page appears after ${(paint / 1000).toFixed(1)} s, usable after ${(usable / 1000).toFixed(1)} s, ${Math.round(firstVisit / 1024)} kB downloaded.`,
  );
  for (const file of files.slice(0, 6))
    notes.push(
      `   ${String(Math.round(file.bytes / 1024)).padStart(4)} kB  ${file.url}  ${file.encoding || 'not compressed'}  cache: ${file.cache || 'none'}`,
    );
  for (const file of files.filter(file => /\.(js|css|svg|html)$|^\/$/.test(file.url) && file.bytes > 2048))
    if (!file.encoding)
      problems.push(`Slow connection: ${file.url} is sent without compression (${Math.round(file.bytes / 1024)} kB)`);
  for (const file of files.filter(file => file.url.startsWith('/assets/')))
    if (!/max-age=31536000/.test(file.cache))
      problems.push(
        `Slow connection: ${file.url} is not kept by the browser for repeat visits (cache: ${file.cache || 'none'})`,
      );
  if (firstVisit / 1024 > firstVisitBudgetKb)
    problems.push(
      `Slow connection: the first visit downloads ${Math.round(firstVisit / 1024)} kB, over the ${firstVisitBudgetKb} kB limit`,
    );
  bytes = 0;
  const again = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.locator('#connection-status').filter({ hasNotText: 'Loading' }).waitFor({ timeout: 180_000 });
  await page.waitForLoadState('networkidle');
  notes.push(
    `Slow connection, second visit: usable after ${((Date.now() - again) / 1000).toFixed(1)} s, ${Math.round(bytes / 1024)} kB downloaded.`,
  );
  await mobile.close();

  console.log('\n' + notes.join('\n'));
  if (problems.length) {
    console.log(`\n${problems.length} problem(s) found:\n- ` + [...new Set(problems)].join('\n- '));
    process.exitCode = 1;
  } else console.log(`\nAccessibility and slow-connection check passed on ${base}.`);
} catch (error) {
  console.log(
    'FAILED:',
    error instanceof Error ? error.message.split('\n').slice(0, 10).join('\n  ') : error,
    problems.length ? '\nProblems found before the failure:\n- ' + [...new Set(problems)].join('\n- ') : '',
  );
  process.exitCode = 1;
} finally {
  await browser.close();
  if (userId) {
    await admin.auth.admin.deleteUser(userId);
    console.log('Cleanup: removed the test account.');
  }
}
