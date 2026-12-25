import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentSecurityPolicy } from '../server/security-headers';

const supabaseUrl = 'https://example-project.supabase.co';

test('the content security policy allows only what the site itself needs', () => {
  const policy = contentSecurityPolicy({ origin: 'https://relofted.example', supabaseUrl });
  assert.deepEqual(policy, {
    defaultSrc: ["'none'"],
    scriptSrc: ["'self'"],
    scriptSrcAttr: ["'none'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'", 'blob:'],
    fontSrc: ["'self'"],
    connectSrc: ["'self'", supabaseUrl],
    manifestSrc: ["'self'"],
    formAction: ["'self'"],
    baseUri: ["'none'"],
    frameAncestors: ["'none'"],
    objectSrc: ["'none'"],
    upgradeInsecureRequests: [],
  });
  // Nothing in the policy lets a page run inline code or styles, or load from any other website.
  const sources = Object.values(policy).flat();
  for (const loose of ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:', 'http:', 'data:'])
    assert.ok(!sources.includes(loose), `${loose} must not be allowed`);
});

test('the policy adapts to a site without a database or without HTTPS', () => {
  const local = contentSecurityPolicy({ origin: 'http://localhost:3000', supabaseUrl: '' });
  assert.deepEqual(local.connectSrc, ["'self'"]);
  // On plain HTTP (a developer's own computer) the browser must not be told to switch to HTTPS.
  assert.equal(local.upgradeInsecureRequests, null);
});

test('pages carry no inline styles or scripts, which the policy would block', () => {
  const pages = [
    'index.html',
    ...readdirSync('public')
      .filter(name => name.endsWith('.html'))
      .map(name => join('public', name)),
  ];
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    assert.doesNotMatch(html, /<style[\s>]/i, `${file} has an inline <style> block`);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${file} has a style attribute`);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, `${file} has an inline script`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${file} has an inline event handler`);
  }
  // HTML built in the browser or on the server must not carry style attributes either.
  for (const folder of ['src', 'server'])
    for (const name of readdirSync(folder).filter(name => name.endsWith('.ts')))
      assert.doesNotMatch(
        readFileSync(join(folder, name), 'utf8'),
        /\sstyle\s*=\s*["'\\]/i,
        `${folder}/${name} builds HTML with a style attribute`,
      );
});

test('browser code loads no validation library, whose start-up probe the policy would refuse', () => {
  // zod tests whether it may build code from text (eval); the policy refuses that, rightly.
  const loadsZod = (file: string, seen = new Set<string>()): boolean => {
    if (seen.has(file)) return false;
    seen.add(file);
    const code = readFileSync(file, 'utf8');
    if (/from\s+['"]zod['"]/.test(code)) return true;
    // Follow real imports and re-exports of the project's own files; type-only imports are erased when built.
    const local = [...code.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+['"](\.[^'"]+)['"]/gm)].map(match =>
      join(file, '..', match[1].replace(/\.js$/, '') + '.ts'),
    );
    return local.some(next => loadsZod(next, seen));
  };
  for (const name of readdirSync('src').filter(name => name.endsWith('.ts')))
    assert.equal(loadsZod(join('src', name)), false, `src/${name} pulls the validation library into the browser`);
  // The check itself can tell: the server's validation does load it.
  assert.equal(loadsZod(join('shared', 'listings.ts')), true);
});
