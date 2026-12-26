// Checks that the test site counts the proxies in front of it correctly (the TRUST_PROXY_HOPS setting).
// If the count is wrong, either every visitor shares one request limit, or a visitor can dodge it.
// Reads only; creates nothing.
//   npx tsx scripts/test-proxy-live.ts
import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readConfig } from '../server/config.js';
import { assertDevelopmentOnly } from './dev-guard.js';

assertDevelopmentOnly(readConfig(dotenv.parse(readFileSync('.env')) as NodeJS.ProcessEnv));
const base = 'https://re-golf-development.onrender.com';
const previewPassword = dotenv.parse(readFileSync('.env.render-preview')).PREVIEW_ACCESS_PASSWORD;
const cookie = { Cookie: 'relofted_preview=' + createHash('sha256').update(previewPassword).digest('hex') };

async function ask(headers: Record<string, string> = {}) {
  const response = await fetch(base + '/api/health/proxy', { headers: { ...cookie, ...headers } });
  assert.equal(response.status, 200, 'the test site answers the proxy check (is the latest build deployed?)');
  return (await response.json()) as { trusted: number; forwarded: number };
}

// Asked several times: requests can arrive through different proxies.
const seen = new Set<number>();
let trusted = 0;
for (let i = 0; i < 5; i++) {
  const answer = await ask();
  trusted = answer.trusted;
  seen.add(answer.forwarded);
}
const counts = [...seen].sort();
console.log(`The site trusts ${trusted} proxy address(es). Proxies added ${counts.join(' or ')} to a plain request.`);
// An address the visitor invents must be added to, not replace, what the proxies report.
const forged = await ask({ 'X-Forwarded-For': '203.0.113.7' });
console.log(`With one invented address sent by the visitor, the site received ${forged.forwarded}.`);

if (counts.length !== 1) {
  console.log('FAIL: the number of proxies varies between requests, so no single setting is right. Ask a developer.');
  process.exitCode = 1;
} else if (counts[0] !== trusted) {
  console.log(
    `FAIL: set TRUST_PROXY_HOPS=${counts[0]} on this service. ` +
      (counts[0] > trusted
        ? 'Today every visitor seems to come from a proxy, so visitors share one request limit.'
        : 'Today a visitor can invent an address and dodge the request limit.'),
  );
  process.exitCode = 1;
} else if (forged.forwarded !== trusted + 1 && forged.forwarded !== trusted) {
  console.log('FAIL: an invented address changed the count in an unexpected way. Ask a developer.');
  process.exitCode = 1;
} else console.log('PASS: the setting matches the proxies in front of the site.');
