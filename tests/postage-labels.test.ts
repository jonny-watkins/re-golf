import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buyLabels, cancelUnusedLabels } from '../server/labels';
import { settleOrders } from '../server/orders';
import { sellerAmount, type Payments } from '../server/payments';
import { expectedMoney } from '../server/reconcile-expect';
import { sendcloudClient } from '../server/sendcloud';

type Row = Record<string, any>;

// Rule: FEE-09 (docs/rules-register.md)
test('the seller is paid the postage only when they arranged it themselves', () => {
  const order = {
    item_pence: 10000,
    delivery_pence: 932,
    partial_item_pence: null,
    label_parcel: null as number | null,
  };
  assert.equal(sellerAmount(order), 10932, 'no label: the seller posted at their own cost and is paid the postage');
  assert.equal(sellerAmount({ ...order, label_parcel: 77 }), 10000, 'Relofted bought the label: the item price only');
  assert.equal(sellerAmount({ ...order, label_parcel: 77, partial_item_pence: 2500 }), 7500);
  // The money check expects the same of Stripe.
  const settled = { funds: 'released', total_pence: 11502, item_pence: 10000, delivery_pence: 932 };
  assert.deepEqual(expectedMoney(settled), { refunded: 0, transferred: 10932 });
  assert.deepEqual(expectedMoney({ ...settled, label_parcel: 77 }), { refunded: 0, transferred: 10000 });
});

// Rules: ORD-17, FEE-09 (docs/rules-register.md)
test('database: a label is recorded once, by the server only, for a paid order with a chosen service', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222';
  const server = async <T = any>(sql: string, params: unknown[] = []) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T;
  };
  const member = async (id: string, action: string, args: { listing?: string; order?: string; text?: string }) => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec('set role authenticated');
    return (
      await db.query<{ r: any }>('select public.order_action($1,$2,$3,$4,$5) as r', [
        action,
        args.listing ?? null,
        action === 'reserve' ? randomUUID() : null,
        args.order ?? null,
        args.text ?? null,
      ])
    ).rows[0].r;
  };
  const share = async (order: string) => {
    await db.exec('reset role');
    return (
      await db.query<{ r: number }>('select private.seller_share(o) as r from public.orders o where id=$1', [order])
    ).rows[0].r;
  };
  const setLabel = (order: string, shipment: string | null = 'ship-1', parcel: number | null = 77) =>
    server('select public.order_set_label($1,$2,$3,$4) as r', [order, shipment, parcel, 'FedEx 123456789012']);
  /** A paid order; with a postage service chosen unless told otherwise. */
  async function paid(chosen = true) {
    await db.exec("reset role; update public.orders set created_at=now()-interval '2 hours'");
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [seller],
      )
    ).rows[0].id;
    const order = await member(buyer, 'reserve', { listing });
    if (chosen)
      await server('select public.order_set_postage($1,$2,$3,$4) as r', [
        order.id,
        'fedex:domestic',
        'FedEx Domestic',
        932,
      ]);
    await server('select public.order_system($1,$2,$3,null) as r', ['payment_succeeded', order.id, 'pi_' + order.id]);
    return order.id as string;
  }
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    for (const id of [seller, buyer]) await db.query("insert into auth.users values($1,'{}',now())", [id]);
    await db.exec('select public.set_checkout_enabled(true); select public.set_require_payouts(false)');

    // 1. A paid order with a chosen service: until the label is bought the seller's share includes the
    //    postage; once Relofted has bought it, the item price only.
    let order = await paid();
    assert.equal(await share(order), 10932);
    const labelled = await setLabel(order);
    assert.deepEqual(
      [labelled.label_shipment, Number(labelled.label_parcel), labelled.label_tracking, labelled.label_at !== null],
      ['ship-1', 77, 'FedEx 123456789012', true],
    );
    assert.equal(await share(order), 10000);
    // A repeated run records nothing new, even with another label's details.
    assert.equal((await setLabel(order, 'ship-2', 88)).label_shipment, 'ship-1');
    // The seller is told the amount they will really receive.
    await member(seller, 'dispatch', { order, text: 'FedEx 123456789012' });
    await member(buyer, 'confirm_delivery', { order });
    await member(buyer, 'accept', { order });
    await db.exec('reset role');
    const told = (
      await db.query<{ pence: number }>(
        "select (data->>'seller_pence')::integer as pence from public.email_outbox where user_id=$1 and data->>'order_id'=$2 and data ? 'seller_pence' order by id desc limit 1",
        [seller, order],
      )
    ).rows[0];
    assert.equal(told?.pence, 10000);
    // A used label cannot be marked cancelled.
    await assert.rejects(server('select public.order_label_cancelled($1) as r', [order]), /label has been used/);

    // 2. Refused: no service chosen (the seller arranges postage), not paid yet, or incomplete details.
    await assert.rejects(setLabel(await paid(false)), /only for a paid order whose buyer chose a postage service/);
    order = await paid();
    await assert.rejects(setLabel(order, ' '), /needs its shipment, parcel and tracking number/);
    await assert.rejects(setLabel(order, 'ship-1', null), /needs its shipment, parcel and tracking number/);
    await assert.rejects(setLabel(randomUUID()), /Order not found/);

    // 3. An unposted order's label is marked cancelled once; a member can do neither.
    await setLabel(order);
    assert.notEqual((await server('select public.order_label_cancelled($1) as r', [order])).label_cancelled_at, null);
    await server('select public.order_label_cancelled($1) as r', [order]);
    await db.exec('reset role');
    const events = (
      await db.query<{ action: string }>('select action from public.order_events where order_id=$1 order by id', [
        order,
      ])
    ).rows;
    assert.deepEqual(events.map(event => event.action).slice(-2), ['label_bought', 'label_cancelled']);
    await db.exec('set role authenticated');
    await assert.rejects(
      db.query('select public.order_set_label($1,$2,$3,$4)', [order, 'x', 1, 'x']),
      /permission denied/,
    );
    await assert.rejects(db.query('select public.order_label_cancelled($1)', [order]), /permission denied/);
  } finally {
    await db.close();
  }
});

/** A database of plain rows that answers the queries the label runs make, and records what they change. */
function fakeAdmin(tables: Record<string, Row[]>, rpcFails = false) {
  const calls: Row[] = [];
  const client = {
    from: (table: string) => {
      let rows = tables[table] || [];
      const query: Row = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (key: string, value: unknown) => ((rows = rows.filter(row => row[key] === value)), query),
        in: (key: string, values: unknown[]) => ((rows = rows.filter(row => values.includes(row[key]))), query),
        is: (key: string, value: unknown) => ((rows = rows.filter(row => (row[key] ?? null) === value)), query),
        not: (key: string, _is: string, value: unknown) => (
          (rows = rows.filter(row => (row[key] ?? null) !== value)),
          query
        ),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return query;
    },
    rpc: async (name: string, args: Row) => {
      calls.push({ rpc: name, ...args });
      return rpcFails ? { data: null, error: { code: '23514', message: 'refused' } } : { data: {}, error: null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}
const tables = () => ({
  orders: [
    { id: 'o1', listing_id: 'l1', seller_id: 's1', item_pence: 10000, postage_code: 'fedex:domestic', status: 'paid' },
    { id: 'o2', listing_id: 'l1', seller_id: 's2', item_pence: 5000, postage_code: 'fedex:domestic', status: 'paid' },
    { id: 'by-hand', listing_id: 'l1', seller_id: 's1', item_pence: 5000, postage_code: null, status: 'paid' },
    { id: 'has-label', listing_id: 'l1', seller_id: 's1', postage_code: 'x', status: 'paid', label_parcel: 5 },
    { id: 'not-paid', listing_id: 'l1', seller_id: 's1', postage_code: 'x', status: 'awaiting_payment' },
    { id: 'c1', status: 'cancelled', label_parcel: 9, label_shipment: 'ship-9' },
    { id: 'c-posted', status: 'cancelled', label_parcel: 8, label_shipment: 'ship-8', dispatched_at: '2026-12-01' },
    { id: 'c-done', status: 'cancelled', label_parcel: 7, label_shipment: 'ship-7', label_cancelled_at: '2026-12-01' },
  ],
  listings: [{ id: 'l1', category: 'Drivers', parcel_size: null }],
  seller_addresses: [
    {
      seller_id: 's1',
      name: 'Test Seller',
      line1: '1 Test Fairway',
      line2: null,
      city: 'Leeds',
      postcode: 'LS1 4AP',
      phone: null,
    },
  ],
  order_addresses: [
    { order_id: 'o1', name: 'Test Buyer', line1: '2 Test Green', line2: null, city: 'Manchester', postcode: 'M1 1AE' },
    { order_id: 'o2', name: 'Test Buyer', line1: '2 Test Green', line2: null, city: 'Manchester', postcode: 'M1 1AE' },
  ],
});

// Rule: ORD-17 (docs/rules-register.md)
test('a label is bought for each paid order with a chosen service and no label, and a failure does not stop the rest', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const asked: Row[] = [];
  const sendcloud = {
    createLabel: async (input: Row) => {
      asked.push(input);
      return { shipment: 'ship-1', parcel: 77, tracking: '123456789012', trackingUrl: '', carrier: 'FedEx' };
    },
  };
  const admin = fakeAdmin(tables());
  assert.deepEqual(await buyLabels(admin.client, sendcloud), { labels_bought: 1, labels_failed: 1 });
  // Only o1 could be made: o2's seller has no sending address. Orders posted by hand, already
  // labelled or not paid are not looked at.
  assert.deepEqual(asked, [
    {
      order: 'o1',
      option: 'fedex:domestic',
      size: 'long',
      from: { name: 'Test Seller', line1: '1 Test Fairway', line2: '', city: 'Leeds', postcode: 'LS1 4AP', phone: '' },
      to: { name: 'Test Buyer', line1: '2 Test Green', line2: '', city: 'Manchester', postcode: 'M1 1AE' },
      itemPence: 10000,
    },
  ]);
  assert.deepEqual(admin.calls, [
    { rpc: 'order_set_label', p_order: 'o1', p_shipment: 'ship-1', p_parcel: 77, p_tracking: 'FedEx 123456789012' },
  ]);
  // The failure is reported with the order's number and nothing about a person.
  assert.equal(errors.mock.callCount(), 1);
  const report = JSON.stringify(errors.mock.calls[0].arguments.map(String));
  assert.match(report, /sending address is missing/);
  assert.doesNotMatch(report, /Test Buyer|Test Green|M1 1AE/);
});

// Rule: ORD-17 (docs/rules-register.md)
test('the label of an order cancelled before posting is cancelled with the carrier, once', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const cancelled: string[] = [];
  const admin = fakeAdmin(tables());
  const done = await cancelUnusedLabels(admin.client, { cancel: async shipment => (cancelled.push(shipment), true) });
  assert.deepEqual(done, { labels_cancelled: 1, labels_failed: 0 });
  assert.deepEqual(cancelled, ['ship-9'], 'not a posted parcel, nor one already cancelled');
  assert.deepEqual(admin.calls, [{ rpc: 'order_label_cancelled', p_order: 'c1' }]);
  // The carrier will not cancel: nothing is recorded, it is reported and tried again next run.
  const refused = fakeAdmin(tables());
  assert.deepEqual(await cancelUnusedLabels(refused.client, { cancel: async () => false }), {
    labels_cancelled: 0,
    labels_failed: 1,
  });
  assert.deepEqual(refused.calls, []);
  assert.equal(errors.mock.callCount(), 1);
});

// Rule: ORD-17 (docs/rules-register.md)
test('Sendcloud: a label is asked for by the order number, with the test carrier unless real labels are on', async () => {
  const requests: { method: string; url: string; body: Row | null; accept: string }[] = [];
  let status = 201;
  const fetcher = (async (url: string, init: RequestInit) => {
    requests.push({
      method: String(init.method),
      url: url.replace('https://panel.sendcloud.sc/api/v3', ''),
      body: init.body ? JSON.parse(String(init.body)) : null,
      accept: (init.headers as Row).Accept,
    });
    if (url.includes('/documents/label')) return new Response('%PDF-made-up', { status: 200 });
    if (url.endsWith('/cancel')) return new Response('{}', { status });
    return Response.json(
      status === 422
        ? { errors: [{ detail: 'The postal code is not valid' }] }
        : {
            data: {
              id: 'ship-1',
              carrier: { code: 'fedex', name: 'FedEx' },
              parcels: [{ id: 77, tracking_number: '123456789012', tracking_url: 'https://track.example/1' }],
            },
          },
      { status },
    );
  }) as typeof fetch;
  const key = ['made', 'up'].join('-');
  const settings = { publicKey: key, secretKey: key, webhookSecret: '', vatBps: 2000 };
  const input = {
    order: '8e27ba35-a677-451e-9044-8867be143c27',
    option: 'fedex:domestic',
    size: 'club' as const,
    from: { name: 'Test Seller', line1: '1 Test Fairway', line2: '', city: 'Leeds', postcode: 'LS1 4AP', phone: '' },
    to: { name: 'Test Buyer', line1: '2 Test Green', line2: 'Flat 2', city: 'Manchester', postcode: 'M1 1AE' },
    itemPence: 2000,
  };
  const test = sendcloudClient({ ...settings, testLabels: true }, fetcher);
  assert.deepEqual(await test.createLabel(input), {
    shipment: 'ship-1',
    parcel: 77,
    tracking: '123456789012',
    trackingUrl: 'https://track.example/1',
    carrier: 'FedEx',
  });
  const sent = requests[0];
  assert.deepEqual([sent.method, sent.url], ['POST', '/shipments/announce']);
  // The free test carrier, whatever the buyer chose: no real label is bought outside live trading.
  assert.equal(sent.body!.ship_with.properties.shipping_option_code, 'test_carrier:national');
  // The order's own number makes a repeated request return the same label.
  assert.equal(sent.body!.external_reference_id, input.order);
  assert.deepEqual(sent.body!.to_address, {
    name: 'Test Buyer',
    address_line_1: '2 Test Green',
    address_line_2: 'Flat 2',
    postal_code: 'M1 1AE',
    city: 'Manchester',
    country_code: 'GB',
  });
  assert.doesNotMatch(JSON.stringify(sent.body), /email|@/, 'the buyer’s email address is not sent to the carrier');
  // With real labels on, the service the buyer chose and paid for.
  const real = sendcloudClient({ ...settings, testLabels: false }, fetcher);
  await real.createLabel(input);
  assert.equal(requests[1].body!.ship_with.properties.shipping_option_code, 'fedex:domestic');
  // Asked again for the same order, Sendcloud answers 409 with the label already made.
  status = 409;
  assert.equal((await test.createLabel(input)).shipment, 'ship-1');
  // A refusal says why, for the error report.
  status = 422;
  await assert.rejects(test.createLabel(input), /Label not created \(422\): The postal code is not valid/);

  requests.length = 0;
  assert.equal((await test.labelPdf(77)).toString(), '%PDF-made-up');
  assert.deepEqual(
    [requests[0].url, requests[0].accept],
    ['/parcels/77/documents/label?paper_size=A4', 'application/pdf'],
  );
  // Cancelling: done or queued is yes, already gone is yes, "cannot be cancelled" is no.
  for (const [code, answer] of [
    [200, true],
    [202, true],
    [404, true],
    [409, false],
  ] as const) {
    status = code;
    assert.equal(await test.cancel('ship-1'), answer, String(code));
  }
  status = 500;
  await assert.rejects(test.cancel('ship-1'), /Label not cancelled \(500\)/);
});

// Rule: ORD-17 (docs/rules-register.md)
test('each settlement run buys and cancels labels when postage labels are switched on, and not otherwise', async t => {
  t.mock.method(console, 'error', () => {});
  const sendcloud = {
    createLabel: async () => ({
      shipment: 'ship-1',
      parcel: 77,
      tracking: '123456789012',
      trackingUrl: '',
      carrier: 'FedEx',
    }),
    cancel: async () => true,
    tracking: async () => [],
  };
  const on = fakeAdmin(tables());
  const ran = await settleOrders(on.client, {} as Payments, sendcloud);
  assert.deepEqual(
    [ran.labels_bought, ran.labels_cancelled, ran.labels_failed],
    [1, 1, 1],
    'one bought, one cancelled, and one that could not be made did not stop the run',
  );
  const off = fakeAdmin(tables());
  const without = await settleOrders(off.client, {} as Payments);
  assert.equal('labels_bought' in without, false);
  assert.deepEqual(
    off.calls.filter(call => /label/.test(call.rpc)),
    [],
  );
});
