import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import { forwardedCount } from '../server/proxy-check';

test('the proxy check counts the addresses that proxies added to a request', async () => {
  assert.equal(forwardedCount(undefined), 0);
  assert.equal(forwardedCount(''), 0);
  assert.equal(forwardedCount('203.0.113.7'), 1);
  assert.equal(forwardedCount('203.0.113.7, 198.51.100.2 ,192.0.2.9'), 3);
  // A header sent more than once arrives as a list.
  assert.equal(forwardedCount(['203.0.113.7', '198.51.100.2, 192.0.2.9']), 3);

  // The site reports the count beside its own setting, and nothing about the visitor.
  const server = createApp(readConfig({ TRUST_PROXY_HOPS: '2' })).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const direct = await fetch(base + '/api/health/proxy');
    assert.deepEqual(await direct.json(), { trusted: 2, forwarded: 0 });
    const proxied = await fetch(base + '/api/health/proxy', {
      headers: { 'X-Forwarded-For': '203.0.113.7, 198.51.100.2' },
    });
    assert.deepEqual(await proxied.json(), { trusted: 2, forwarded: 2 });
  } finally {
    server.close();
  }
});
