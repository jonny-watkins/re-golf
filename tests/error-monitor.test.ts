import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { afterEach, beforeEach, mock } from 'node:test';
import {
  flushErrorReports,
  readErrorMonitorSettings,
  reportError,
  startErrorMonitor,
  stopErrorMonitor,
} from '../server/error-monitor.js';

// A made-up monitoring address, built here so no real one is ever written down.
const key = 'ab12'.repeat(8);
const dsn = `https://${key}@o123.ingest.de.sentry.io/456`;

type Sent = { url: string; headers: Record<string, string>; event: any };

/** Starts the monitor with a stand-in for the network, and returns what it would have sent. */
function started(limit?: number) {
  const sent: Sent[] = [];
  startErrorMonitor({
    ...readErrorMonitorSettings({ ERROR_MONITOR_DSN: dsn, RENDER_GIT_COMMIT: 'abc1234' })!,
    site: 'test.example',
    limit,
    send: async (url, init) => {
      const lines = String(init?.body).split('\n');
      sent.push({ url: String(url), headers: init?.headers as Record<string, string>, event: JSON.parse(lines[2]) });
      return new Response('{}');
    },
  });
  return sent;
}

beforeEach(() => {
  mock.method(console, 'error', () => {});
});
afterEach(() => {
  stopErrorMonitor();
  mock.restoreAll();
});

test('with no monitoring address, an error is still written to the server log and nothing is sent', async () => {
  assert.equal(readErrorMonitorSettings({}), null);
  reportError('Refund failed for order', new Error('card network down'), { order: 'order-1' });
  await flushErrorReports();
  const logged = (console.error as any).mock.calls.map((call: any) => call.arguments.join(' ')).join('\n');
  assert.match(logged, /Refund failed for order/);
  assert.match(logged, /order-1/);
  assert.match(logged, /card network down/);
});

test('a monitoring address that is not a Sentry address stops the server starting', () => {
  assert.throws(() => readErrorMonitorSettings({ ERROR_MONITOR_DSN: 'https://example.com/1' }), /ERROR_MONITOR_DSN/);
  assert.throws(() => readErrorMonitorSettings({ ERROR_MONITOR_DSN: `http://${key}@o1.ingest.sentry.io/2` }));
});

test('an error is sent to the monitoring service with what failed, where and which release', async () => {
  const sent = started();
  reportError('Refund failed for order', new TypeError('card network down'), { order: 'order-1' });
  await flushErrorReports();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://o123.ingest.de.sentry.io/api/456/envelope/');
  assert.match(sent[0].headers['X-Sentry-Auth'], new RegExp(`sentry_key=${key}`));
  const event = sent[0].event;
  assert.equal(event.level, 'error');
  assert.equal(event.environment, 'test.example');
  assert.equal(event.release, 'abc1234');
  assert.deepEqual(event.extra, { order: 'order-1' });
  const failure = event.exception.values[0];
  assert.equal(failure.type, 'TypeError');
  assert.equal(failure.value, 'Refund failed for order: card network down');
  const frames = failure.stacktrace.frames;
  assert.ok(frames.length > 0);
  // The service wants the newest call last.
  assert.match(frames.at(-1).filename, /error-monitor\.test\.ts$/);
  assert.equal(typeof frames.at(-1).lineno, 'number');
});

test('a report with no error object is sent as a plain message', async () => {
  const sent = started();
  reportError('Payment event for unknown order', undefined, { event: 'evt_1' });
  await flushErrorReports();
  assert.equal(sent[0].event.message, 'Payment event for unknown order');
  assert.equal(sent[0].event.exception, undefined);
});

test('email addresses and keys are removed before anything leaves the server', async () => {
  const sent = started();
  const address = ['sam', 'example.com'].join('@');
  const secret = ['sk', 'live', 'x'.repeat(24)].join('_');
  reportError('Request failed', new Error(`duplicate key for ${address} using ${secret}`), { path: `/api/${address}` });
  await flushErrorReports();
  const text = JSON.stringify(sent[0].event);
  assert.ok(!text.includes(address));
  assert.ok(!text.includes(secret));
  assert.match(text, /duplicate key for \[email\] using \[key\]/);
  // Nothing about the person or their request is attached.
  assert.equal(sent[0].event.user, undefined);
  assert.equal(sent[0].event.request, undefined);
});

test('a burst of errors is capped, so one fault cannot use up the monitoring allowance', async () => {
  const sent = started(3);
  for (let i = 0; i < 10; i++) reportError('Clean-up failed', new Error('boom'));
  await flushErrorReports();
  assert.equal(sent.length, 3);
});

test('a monitoring service that is down never breaks the server', async () => {
  startErrorMonitor({
    ...readErrorMonitorSettings({ ERROR_MONITOR_DSN: dsn })!,
    site: 'test.example',
    send: async () => {
      throw new Error('network unreachable');
    },
  });
  assert.doesNotThrow(() => reportError('Refund failed for order', new Error('x')));
  await flushErrorReports();
});

test('a report really arrives over the network in the form the service accepts', async () => {
  const received: { path: string; auth: string; type: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      received.push({
        path: req.url || '',
        auth: String(req.headers['x-sentry-auth']),
        type: String(req.headers['content-type']),
        body,
      });
      res.end('{}');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    startErrorMonitor({
      endpoint: `http://127.0.0.1:${port}/api/456/envelope/`,
      key,
      release: '',
      site: 'test.example',
    });
    reportError('Release failed for order', new Error('transfer refused'));
    await flushErrorReports();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert.equal(received.length, 1);
  assert.equal(received[0].path, '/api/456/envelope/');
  assert.match(received[0].auth, /^Sentry sentry_version=7, sentry_key=/);
  assert.equal(received[0].type, 'application/x-sentry-envelope');
  const [header, item, event] = received[0].body.split('\n').map(line => JSON.parse(line));
  assert.match(header.event_id, /^[0-9a-f]{32}$/);
  assert.equal(item.type, 'event');
  assert.equal(event.event_id, header.event_id);
  assert.equal(event.platform, 'node');
});
