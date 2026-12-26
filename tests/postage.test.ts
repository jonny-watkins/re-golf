import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import type { Payments } from '../server/payments';
import { postageOptions } from '../server/postage';
import { choosePostage, sendcloudClient } from '../server/sendcloud';

type Row = Record<string, any>;
const fedex = { code: 'fedex:domestic/economy', carrier: 'fedex', name: 'FedEx FedEx Domestic', pence: 932 };

/** A database holding one listing and, unless told otherwise, its seller's sending address. */
function fakeAdmin(listing: Row | null, postcode: string | null = 'LS1 4AP') {
  const tables: Record<string, Row[]> = {
    listings: listing ? [{ id: 'l1', seller_id: 's1', status: 'active', ...listing }] : [],
    seller_addresses: postcode ? [{ seller_id: 's1', postcode }] : [],
  };
  return {
    from: (table: string) => {
      let rows = tables[table];
      const query: Row = {
        select: () => query,
        eq: (key: string, value: unknown) => ((rows = rows.filter(row => row[key] === value)), query),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}
/** A raw service as Sendcloud returns it. */
const raw = (code: string, carrier: string, price: string, over: Row = {}) => ({
  code,
  carrier: { code: carrier, name: carrier.toUpperCase() },
  product: { name: 'Standard' },
  functionalities: { first_mile: 'dropoff', last_mile: 'home_delivery' },
  max_dimensions: { length: '274.00', unit: 'cm' },
  quotes: [{ price: { total: { value: price, currency: 'GBP' } } }],
  ...over,
});

// Rule: FEE-07 (docs/rules-register.md)
test('postage services offered: long enough, home delivery, priced in pounds with VAT, cheapest of each carrier', () => {
  const options = choosePostage(
    [
      raw('fedex:domestic', 'fedex', '8.00'),
      raw('fedex:domestic/economy', 'fedex', '7.76'),
      raw('fedex:domestic/agecheck=18', 'fedex', '1.00'),
      raw('fedex:domestic/delivery_before=1200', 'fedex', '1.00'),
      raw('dpd:short', 'dpd', '2.00', { max_dimensions: { length: '1000', unit: 'mm' } }),
      raw('inpost:locker', 'inpost', '2.00', {
        functionalities: { first_mile: 'dropoff', last_mile: 'service_point' },
      }),
      raw('ups:collect', 'ups', '2.00', { functionalities: { first_mile: 'pickup', last_mile: 'home_delivery' } }),
      raw('evri:euro', 'evri', '2.00', { quotes: [{ price: { total: { value: '2.00', currency: 'EUR' } } }] }),
      raw('rm:unpriced', 'rm', '0', { quotes: [] }),
      raw('test_carrier:national', 'test_carrier', '0.50'),
      raw('parcelforce:48', 'parcelforce', '9.99', {
        carrier: { code: 'parcelforce', name: 'Parcelforce by Sendcloud' },
        product: { name: 'Parcelforce express48' },
      }),
    ],
    'long',
    2000,
  );
  // £7.76 plus 20% VAT is £9.312, rounded up to the penny so Relofted never pays part of it.
  assert.deepEqual(options, [
    { code: 'fedex:domestic/economy', carrier: 'fedex', name: 'FEDEX Standard', pence: 932 },
    // A product name that already starts with the carrier's is not given it twice.
    { code: 'parcelforce:48', carrier: 'parcelforce', name: 'Parcelforce express48', pence: 1199 },
  ]);
  // At most three are offered.
  const many = ['a', 'b', 'c', 'd'].map((carrier, i) => raw(carrier + ':x', carrier, String(5 - i)));
  assert.deepEqual(
    choosePostage(many, 'small', 0).map(option => option.pence),
    [200, 300, 400],
  );
});

test('postage prices are asked for by parcel size and seller postcode, and kept for ten minutes', async () => {
  const requests: { url: string; headers: Row; body: Row }[] = [];
  let fail = false;
  const fetcher = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: init.headers as Row, body: JSON.parse(String(init.body)) });
    if (fail) return new Response('{}', { status: 503 });
    return Response.json({ data: [raw('fedex:domestic/economy', 'fedex', '7.76')] });
  }) as typeof fetch;
  const key = ['made', 'up'].join('-');
  const client = sendcloudClient(
    { publicKey: key, secretKey: key, webhookSecret: '', testLabels: true, vatBps: 2000 },
    fetcher,
  );
  assert.deepEqual(
    (await client.options('long', 'LS1 4AP')).map(option => option.pence),
    [932],
  );
  assert.equal(requests[0].url, 'https://panel.sendcloud.sc/api/v3/shipping-options');
  assert.match(requests[0].headers.Authorization, /^Basic /);
  assert.deepEqual(requests[0].body, {
    from_address: { country_code: 'GB', postal_code: 'LS1 4AP' },
    to_address: { country_code: 'GB' },
    parcels: [
      { dimensions: { length: '120', width: '15', height: '10', unit: 'cm' }, weight: { value: '2', unit: 'kg' } },
    ],
    calculate_quotes: true,
  });
  await client.options('long', 'LS1 4AP');
  assert.equal(requests.length, 1, 'the same question is not asked twice within ten minutes');
  await client.options('set', 'LS1 4AP');
  assert.equal(requests.length, 2);
  // A failure is not remembered: the next buyer asks again.
  fail = true;
  await assert.rejects(client.options('small', 'LS1 4AP'), /Postage prices unavailable \(503\)/);
  fail = false;
  assert.equal((await client.options('small', 'LS1 4AP')).length, 1);
});

// Rule: FEE-07 (docs/rules-register.md)
test('postage choices for a listing, or none when postage is the fixed charge', async t => {
  const asked: [string, string][] = [];
  const sendcloud = { options: async (size: any, postcode: string) => (asked.push([size, postcode]), [fedex]) };
  assert.deepEqual(await postageOptions(fakeAdmin({ parcel_size: 'set', category: 'Irons' }), sendcloud, 'l1'), [
    fedex,
  ]);
  // A listing from before parcel sizes takes the usual parcel for its category.
  await postageOptions(fakeAdmin({ parcel_size: null, category: 'Drivers' }), sendcloud, 'l1');
  assert.deepEqual(asked, [
    ['set', 'LS1 4AP'],
    ['long', 'LS1 4AP'],
  ]);
  asked.length = 0;
  // Nothing to choose: labels not switched on, no such listing, not on sale, or no sending address.
  assert.equal(await postageOptions(fakeAdmin({ category: 'Irons' }), null, 'l1'), null);
  assert.equal(await postageOptions(fakeAdmin(null), sendcloud, 'l1'), null);
  assert.equal(await postageOptions(fakeAdmin({ category: 'Irons', status: 'sold' }), sendcloud, 'l1'), null);
  assert.equal(await postageOptions(fakeAdmin({ category: 'Irons' }, null), sendcloud, 'l1'), null);
  assert.deepEqual(asked, [], 'Sendcloud is not asked when there is nothing to price');
  assert.equal(await postageOptions(fakeAdmin({ category: 'Irons' }), { options: async () => [] }, 'l1'), null);
  // Prices cannot be had: reported once, with nothing about the listing or its seller.
  const errors = t.mock.method(console, 'error', () => {});
  const broken = { options: async () => Promise.reject(new Error('Postage prices unavailable (503)')) };
  assert.equal(await postageOptions(fakeAdmin({ category: 'Irons' }), broken, 'l1'), null);
  assert.equal(errors.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(errors.mock.calls[0].arguments.map(String)), /l1|s1|LS1/);
});

test('the postage route answers signed-in members only, and never gives the seller’s postcode', async () => {
  const users: Record<string, Row> = {
    buyer: { id: 'b', email: 'buyer@example.com', email_confirmed_at: '2026-01-01' },
  };
  const client = (token?: string) =>
    ({
      auth: { getUser: async () => ({ data: { user: users[token || ''] || null }, error: null }) },
    }) as unknown as SupabaseClient;
  const config = readConfig({
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_STORAGE_SECRET: 'sb_secret_test',
  });
  const listing = '22222222-2222-4222-8222-222222222222';
  const admin = fakeAdmin({ id: listing, category: 'Irons', parcel_size: 'club' });
  const server = createApp(config, client, admin, {} as Payments, undefined, { options: async () => [fedex] }).listen(
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  const call = async (who: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/orders/postage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + who, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  try {
    assert.equal((await call('nobody', { listing_id: listing })).status, 401);
    assert.equal((await call('buyer', { listing_id: 'not-an-id' })).status, 400);
    const answer = await call('buyer', { listing_id: listing });
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.text), { options: [fedex] });
    assert.doesNotMatch(answer.text, /LS1/);
  } finally {
    server.close();
  }
});
