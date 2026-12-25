import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { builtSiteFiles } from '../server/static-files.js';

test('the built site is sent compressed, and files with a fingerprint in their name are kept by the browser', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'relofted-static-'));
  mkdirSync(join(directory, 'assets'));
  writeFileSync(join(directory, 'index.html'), '<!doctype html><title>Test</title>' + '<p>club</p>'.repeat(500));
  writeFileSync(join(directory, 'assets', 'index-abc123.js'), 'console.log("club");'.repeat(500));
  const app = express();
  app.use(builtSiteFiles(directory));
  // A page built by the server after the files, as listing pages are.
  app.get('/listing', (_req, res) => void res.type('html').send('<p>listing</p>'.repeat(500)));
  const server = app.listen(0);
  t.after(() => {
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const get = (path: string) => fetch(base + path, { headers: { 'accept-encoding': 'gzip' } });

  const script = await get('/assets/index-abc123.js');
  assert.equal(script.headers.get('content-encoding'), 'gzip');
  // The name changes whenever the contents do, so the browser never needs to ask again.
  assert.equal(script.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await script.text()).length, 'console.log("club");'.length * 500);

  const page = await get('/');
  assert.equal(page.headers.get('content-encoding'), 'gzip');
  // The page itself keeps its name, so the browser must check for a new one each visit.
  assert.equal(page.headers.get('cache-control'), 'no-cache');

  assert.equal((await get('/listing')).headers.get('content-encoding'), 'gzip');
});
