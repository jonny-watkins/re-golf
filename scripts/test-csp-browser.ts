// Browser check that the content security policy (server/security-headers.ts) blocks nothing
// the site needs. Opens the pages a visitor can reach without signing in, in headless Edge, and
// fails if the browser reports anything refused by the policy or if the styles did not load.
// Changes no data. Needs the built site running:
//   npm run build && npm start            (then, in another window)
//   npm run test:csp:browser              (checks http://localhost:3000)
//   npm run test:csp:browser -- https://re-golf-development.onrender.com
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
// The private preview asks for its password; a local site does not.
const previewPassword =
  base.includes('onrender.com') && existsSync('.env.render-preview')
    ? dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD
    : '';
const paths = [
  '/',
  '/listing/11111111-1111-4111-8111-111111111111',
  '/terms.html',
  '/privacy.html',
  '/buyer-protection.html',
];
const paper = 'rgb(247, 247, 241)'; // --paper in src/styles.css; proves the app's stylesheet was applied

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const problems: string[] = [];
try {
  const context = await browser.newContext({
    ...(previewPassword ? { httpCredentials: { username: 'preview', password: previewPassword } } : {}),
    viewport: { width: 1280, height: 900 },
  });
  // The browser raises this event for anything the policy refuses.
  await context.addInitScript(() => {
    const seen: string[] = ((window as any).__refused = []);
    document.addEventListener('securitypolicyviolation', event =>
      seen.push(`${event.violatedDirective}: ${event.blockedURI || 'inline'}`),
    );
  });
  for (const path of paths) {
    const page = await context.newPage();
    page.on('console', message => {
      if (/Content Security Policy|Content-Security-Policy/i.test(message.text()))
        problems.push(`${path}: ${message.text().slice(0, 200)}`);
    });
    const response = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 120_000 });
    assert.ok(response && response.status() === 200, `${path} answered ${response?.status()}`);
    const policy = response.headers()['content-security-policy'] || '';
    assert.match(policy, /default-src 'none'/, `${path} is not served with the tightened policy: "${policy}"`);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/, `${path} still allows inline code or styles`);
    assert.equal(response.headers()['x-frame-options'], 'DENY', `${path} may be shown in a frame`);
    if (path === '/' || path.startsWith('/listing/')) {
      assert.equal(
        await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
        paper,
        `${path}: the stylesheet was not applied`,
      );
      // Open what a signed-out visitor can: the sign-in window, and a listing if one is shown.
      await page.locator('#account-button').click();
      await page.locator('#auth-dialog[open]').waitFor({ timeout: 10_000 });
      await page.keyboard.press('Escape');
      const examples = page.getByRole('button', { name: 'View examples' });
      if (await examples.isVisible().catch(() => false)) await examples.click();
      const card = page.locator('.listing [data-listing]').first();
      if (await card.isVisible().catch(() => false)) {
        await card.click();
        await page.waitForTimeout(1000);
        await page.keyboard.press('Escape');
      }
    } else {
      assert.ok(
        await page.evaluate(() => document.styleSheets.length > 0 && document.styleSheets[0].cssRules.length > 0),
        `${path}: the stylesheet was not applied`,
      );
    }
    await page.waitForTimeout(500);
    for (const refused of await page.evaluate(() => (window as any).__refused as string[]))
      problems.push(`${path}: ${refused}`);
    console.log('…', path, 'loaded');
    await page.close();
  }
  assert.deepEqual([...new Set(problems)], [], 'the policy refused something the site uses');
  console.log(`\nPolicy check passed on ${base}: ${paths.length} pages, nothing refused, styles applied.`);
} catch (error) {
  console.log('FAILED:', error instanceof Error ? error.message.split('\n').slice(0, 12).join('\n  ') : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
