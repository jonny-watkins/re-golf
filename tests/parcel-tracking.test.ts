import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendcloudClient } from '../server/sendcloud';
import { followParcels, parcelProgress } from '../server/parcel-tracking';

type Row = Record<string, any>;
const at = (phase: string, exception: string | null = null) => ({ phase, exception });

// Rule: ORD-19 (docs/rules-register.md)
test('only the carrier having the parcel counts as posted, and only its delivery as delivered', () => {
  assert.equal(parcelProgress([]), null);
  // A label that has been made but not handed over.
  assert.equal(parcelProgress([at('ready_to_send'), at('announced'), at('announcing')]), null);
  for (const phase of ['dropped', 'accepted', 'sorted', 'in_transit', 'in_delivery', 'attempted', 'pup'])
    assert.equal(parcelProgress([at(phase), at('announced')]), 'posted', phase);
  assert.equal(parcelProgress([at('delivered'), at('in_transit'), at('announced')]), 'delivered');
  // A later note from the carrier does not undo a delivery; a problem on the way does not make one.
  assert.equal(parcelProgress([at('none', 'delivery_delay'), at('delivered'), at('in_transit')]), 'delivered');
  assert.equal(parcelProgress([at('none', 'returned_sender'), at('in_transit')]), 'posted');
  // "Set to delivered by Sendcloud, without a delivery confirmation from the carrier" is not a delivery.
  assert.equal(parcelProgress([at('delivery_forced'), at('in_transit')]), 'posted');
  // A cancelled label, or a status this code has never heard of, moves nothing.
  assert.equal(parcelProgress([at('none', 'cancelled'), at('announced')]), null);
  assert.equal(parcelProgress([at('something_new')]), null);
});

/** Orders as plain rows, answering the queries the tracking run makes and recording what it changes. */
function fakeAdmin(orders: Row[]) {
  const calls: Row[] = [];
  const client = {
    from: () => {
      let rows = orders;
      const query: Row = {
        select: () => query,
        order: () => query,
        limit: () => query,
        in: (key: string, values: unknown[]) => ((rows = rows.filter(row => values.includes(row[key]))), query),
        is: (key: string, value: unknown) => ((rows = rows.filter(row => (row[key] ?? null) === value)), query),
        not: (key: string, _is: string, value: unknown) => (
          (rows = rows.filter(row => (row[key] ?? null) !== value)),
          query
        ),
        then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return query;
    },
    rpc: async (name: string, args: Row) => {
      calls.push({ rpc: name, ...args });
      return { data: {}, error: null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

// Rule: ORD-19 (docs/rules-register.md)
test('each run asks the carrier about every labelled parcel still on its way, and moves the order on', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const orders = [
    { id: 'waiting', status: 'paid', label_parcel: 1, label_tracking: 'Royal Mail AA1' },
    { id: 'scanned', status: 'paid', label_parcel: 2, label_tracking: 'Royal Mail AA2' },
    { id: 'arrived', status: 'dispatched', label_parcel: 3, label_tracking: 'FedEx 3333' },
    { id: 'straight-through', status: 'paid', label_parcel: 4, label_tracking: 'FedEx 4444' },
    { id: 'carrier-down', status: 'dispatched', label_parcel: 5, label_tracking: 'FedEx 5555' },
    { id: 'on-its-way', status: 'dispatched', label_parcel: 6, label_tracking: 'FedEx 6666' },
    // Not followed: no label (the seller's own postage), a cancelled label, or already delivered.
    { id: 'by-hand', status: 'dispatched', label_parcel: null },
    { id: 'cancelled-label', status: 'paid', label_parcel: 7, label_tracking: 'FedEx 7777', label_cancelled_at: 'x' },
    { id: 'done', status: 'delivered', label_parcel: 8, label_tracking: 'FedEx 8888' },
  ];
  const asked: string[] = [];
  const answers: Record<string, ReturnType<typeof at>[]> = {
    AA1: [at('ready_to_send')],
    AA2: [at('accepted')],
    '3333': [at('delivered'), at('in_transit')],
    '4444': [at('delivered')],
    '6666': [at('in_transit')],
  };
  const sendcloud = {
    tracking: async (number: string) => {
      asked.push(number);
      if (number === '5555') throw new Error('Tracking unavailable (500)');
      return answers[number];
    },
  };
  const admin = fakeAdmin(orders);
  assert.deepEqual(await followParcels(admin.client, sendcloud), {
    tracked_posted: 2,
    tracked_delivered: 2,
    tracking_failed: 1,
  });
  // The carrier is asked by the tracking number alone, without the carrier's name in front.
  assert.deepEqual(asked, ['AA1', 'AA2', '3333', '4444', '5555', '6666']);
  assert.deepEqual(admin.calls, [
    { rpc: 'order_label_posted', p_order: 'scanned' },
    { rpc: 'order_system', p_action: 'mark_delivered', p_order: 'arrived', p_ref: null, p_event: null },
    // Delivered before anyone marked it posted: posted first, then delivered.
    { rpc: 'order_label_posted', p_order: 'straight-through' },
    { rpc: 'order_system', p_action: 'mark_delivered', p_order: 'straight-through', p_ref: null, p_event: null },
  ]);
  // One carrier fault is reported with the order's number, and the rest still ran.
  assert.equal(errors.mock.callCount(), 1);
  assert.match(JSON.stringify(errors.mock.calls[0].arguments.map(String)), /carrier-down/);
});

// Rule: ORD-19 (docs/rules-register.md)
test('Sendcloud: tracking is read by tracking number; an unknown parcel has no events', async () => {
  const requests: string[] = [];
  let status = 200;
  const fetcher = (async (url: string) => {
    requests.push(url.replace('https://panel.sendcloud.sc/api/v3', ''));
    return Response.json(
      status === 200
        ? {
            data: {
              events: [{ event_at: '2026-12-26T10:00:00Z', phase: 'in_transit', exception: null, sub_status: null }],
            },
          }
        : { detail: 'Parcel does not exist' },
      { status },
    );
  }) as typeof fetch;
  const key = ['made', 'up'].join('-');
  const client = sendcloudClient(
    { publicKey: key, secretKey: key, webhookSecret: '', vatBps: 2000, testLabels: true },
    fetcher,
  );
  assert.deepEqual(await client.tracking('AB 123/4'), [{ phase: 'in_transit', exception: null }]);
  assert.deepEqual(requests, ['/parcels/tracking/AB%20123%2F4?exclude_informative_events=true']);
  status = 404;
  assert.deepEqual(await client.tracking('none'), []);
  status = 500;
  await assert.rejects(client.tracking('x'), /Tracking unavailable \(500\)/);
});

// Rule: ORD-19 (docs/rules-register.md)
test('database: the carrier scan marks a labelled order posted once, tells the buyer, and only the server can', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222';
  const server = async <T = any>(sql: string, params: unknown[] = []) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T;
  };
  async function paid(labelled: boolean) {
    await db.exec("reset role; update public.orders set created_at=now()-interval '2 hours'");
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [seller],
      )
    ).rows[0].id;
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer]);
    await db.exec('set role authenticated');
    const order = (
      await db.query<{ r: any }>("select public.order_action('reserve',$1,$2,null,null) as r", [listing, randomUUID()])
    ).rows[0].r;
    await server('select public.order_set_postage($1,$2,$3,$4) as r', [
      order.id,
      'fedex:domestic',
      'FedEx Domestic',
      932,
    ]);
    await server('select public.order_system($1,$2,$3,null) as r', ['payment_succeeded', order.id, 'pi_' + order.id]);
    if (labelled)
      await server('select public.order_set_label($1,$2,$3,$4) as r', [order.id, 'ship-1', 77, 'FedEx 123456789012']);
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

    const order = await paid(true);
    const posted = await server('select public.order_label_posted($1) as r', [order]);
    assert.deepEqual(
      [posted.status, posted.tracking, posted.dispatched_at !== null],
      ['dispatched', 'FedEx 123456789012', true],
    );
    // Asked again, nothing more happens; and the delivered scan then starts the buyer's 48 hours.
    await server('select public.order_label_posted($1) as r', [order]);
    const delivered = await server("select public.order_system('mark_delivered',$1,null,null) as r", [order]);
    assert.equal(delivered.status, 'delivered');
    assert.ok(Math.abs((Date.parse(delivered.release_at) - Date.now()) / 3_600_000 - 48) < 0.1, 'the hold is 48 hours');
    await db.exec('reset role');
    const log = (
      await db.query<{ action: string }>('select action from public.order_events where order_id=$1 order by id', [
        order,
      ])
    ).rows.map(row => row.action);
    assert.deepEqual(log.slice(-2), ['dispatch', 'mark_delivered'], 'posted was recorded once');
    const emails = (
      await db.query<{ template: string }>(
        "select template from public.email_outbox where user_id=$1 and data->>'order_id'=$2 order by id",
        [buyer, order],
      )
    ).rows.map(row => row.template);
    assert.deepEqual(emails.slice(-2), ['order_posted', 'order_check'], 'the buyer is told both times');

    // An order with no label is the seller's to mark posted; and a member cannot call this at all.
    await assert.rejects(
      server('select public.order_label_posted($1) as r', [await paid(false)]),
      /no postage label to follow/,
    );
    await db.exec('reset role; set role authenticated');
    await assert.rejects(db.query('select public.order_label_posted($1)', [order]), /permission denied/);
  } finally {
    await db.close();
  }
});
