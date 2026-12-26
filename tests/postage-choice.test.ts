import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import { deliveryLine, type Payments } from '../server/payments';
import { chosenPostage } from '../server/postage';

type Row = Record<string, any>;

const fedex = { code: 'fedex:domestic/economy', carrier: 'fedex', name: 'FedEx Domestic', pence: 932 };
const royal = { code: 'royal_mail:tracked_48', carrier: 'royal_mail', name: 'Royal Mail Tracked 48', pence: 418 };

// Rule: FEE-08 (docs/rules-register.md)
test('the buyer must choose one of the services offered, at the price they were shown', () => {
  const refused = (status: number, words: RegExp) => (error: Error & { status?: number }) =>
    error.status === status && words.test(error.message);
  // Nothing to choose: the fixed charge applies and no choice is recorded.
  assert.equal(chosenPostage(null, undefined, undefined), null);
  assert.deepEqual(chosenPostage([royal, fedex], fedex.code, 932), fedex);
  assert.throws(() => chosenPostage([royal, fedex], undefined, undefined), refused(409, /Choose a postage service/));
  assert.throws(() => chosenPostage([royal, fedex], 'dpd:next_day', 100), refused(409, /no longer offered/));
  // The price moved since the buyer was shown it: they are asked to look again, never charged the new price unseen.
  assert.throws(() => chosenPostage([royal, fedex], fedex.code, 900), refused(409, /price of postage has changed/));
  assert.throws(
    () => chosenPostage([royal, fedex], fedex.code, undefined),
    refused(409, /price of postage has changed/),
  );
  // The buyer was shown services, and now there are none (prices cannot be had): not the fixed charge unseen.
  assert.throws(() => chosenPostage(null, fedex.code, 932), refused(503, /Postage prices could not be loaded/));
});

// Rule: FEE-08 (docs/rules-register.md)
test('database: only the server records the chosen postage, once, before the payment page; the total follows', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222';
  const server = async <T = any>(sql: string, params: unknown[] = []) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T;
  };
  const setPostage = (order: string, code: string | null, name: string | null, pence: number | null) =>
    server('select public.order_set_postage($1,$2,$3,$4) as r', [order, code, name, pence]);
  async function reserved() {
    await db.exec("reset role; update public.orders set created_at=now()-interval '2 hours'");
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [seller],
      )
    ).rows[0].id;
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer]);
    await db.exec('set role authenticated');
    return (
      await db.query<{ r: any }>('select public.order_action($1,$2,$3,$4,$5) as r', [
        'reserve',
        listing,
        randomUUID(),
        null,
        null,
      ])
    ).rows[0].r;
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

    // 1. Reserved at the fixed charge; the server then records the buyer's choice and the total follows.
    let order = await reserved();
    assert.deepEqual([order.delivery_pence, order.total_pence, order.postage_code], [595, 10000 + 570 + 595, null]);
    order = await setPostage(order.id, fedex.code, fedex.name, fedex.pence);
    assert.deepEqual(
      [order.delivery_pence, order.total_pence, order.postage_code, order.postage_name],
      [932, 10000 + 570 + 932, fedex.code, fedex.name],
    );
    // The same choice again (a retried request) changes nothing; a different one is refused.
    assert.equal((await setPostage(order.id, fedex.code, fedex.name, fedex.pence)).delivery_pence, 932);
    await assert.rejects(
      setPostage(order.id, royal.code, royal.name, royal.pence),
      /only be chosen when the order is first made/,
    );
    await db.exec('reset role');
    const events = (
      await db.query<{ action: string }>('select action from public.order_events where order_id=$1 order by id', [
        order.id,
      ])
    ).rows;
    assert.deepEqual(
      events.map(event => event.action),
      ['reserve', 'postage_chosen'],
    );

    // 2. A member cannot set their own postage price, by the function or by writing to the order.
    await db.exec('set role authenticated');
    await assert.rejects(
      db.query('select public.order_set_postage($1,$2,$3,$4)', [order.id, 'x', 'x', 1]),
      /permission denied/,
    );
    await assert.rejects(
      db.query('update public.orders set delivery_pence = 1 where id = $1', [order.id]),
      /permission denied/,
    );

    // 3. Refused once the payment page exists, once paid, and for a price or service that is not one.
    order = await reserved();
    await db.exec('reset role');
    await db.query("update public.orders set checkout_ref = 'cs_made_up' where id = $1", [order.id]);
    await assert.rejects(
      setPostage(order.id, fedex.code, fedex.name, fedex.pence),
      /only be chosen when the order is first made/,
    );
    order = await reserved();
    await server('select public.order_system($1,$2,$3,null) as r', ['payment_succeeded', order.id, 'pi_' + order.id]);
    await assert.rejects(
      setPostage(order.id, fedex.code, fedex.name, fedex.pence),
      /only be chosen when the order is first made/,
    );
    order = await reserved();
    for (const pence of [0, -5, 100001, null])
      await assert.rejects(setPostage(order.id, fedex.code, fedex.name, pence), /postage price is not valid/);
    await assert.rejects(setPostage(order.id, ' ', fedex.name, 932), /postage service is required/);
    await assert.rejects(setPostage(randomUUID(), fedex.code, fedex.name, 932), /Order not found/);
  } finally {
    await db.close();
  }
});

// Rule: FEE-08 (docs/rules-register.md)
test('buying with a chosen service: the server records it with its own key, then makes the payment page', async () => {
  const listing = '33333333-3333-4333-8333-333333333333';
  const calls: Row[] = [];
  const reserved = {
    id: 'o1',
    status: 'awaiting_payment',
    delivery_pence: 595,
    checkout_ref: null,
    postage_code: null,
  };
  let setPostageFails = false;
  let listingStatus = 'active';
  let earlierOrder: Row[] = [];
  const table = (rows: Row[]) => {
    const query: Row = {
      select: () => query,
      update: () => query,
      is: () => query,
      eq: (key: string, value: unknown) => ((rows = rows.filter(row => row[key] === value)), query),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
    };
    return query;
  };
  const member = {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'b', email: 'buyer@example.com', email_confirmed_at: '2026-01-01' } },
        error: null,
      }),
    },
    // The buyer's own order for this request, if an earlier try made one.
    from: () => {
      const query: Row = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: earlierOrder[0] ?? null, error: null }),
      };
      return query;
    },
    rpc: async (name: string, args: Row) => {
      calls.push({ as: 'member', rpc: name, action: args.p_action });
      return { data: reserved, error: null };
    },
  } as unknown as SupabaseClient;
  const admin = {
    from: (name: string) =>
      table(
        name === 'listings'
          ? [{ id: listing, seller_id: 's1', status: listingStatus, category: 'Drivers', parcel_size: 'long' }]
          : name === 'seller_addresses'
            ? [{ seller_id: 's1', postcode: 'LS1 4AP' }]
            : [],
      ),
    rpc: async (name: string, args: Row) => {
      calls.push({ as: 'server', rpc: name, ...args });
      return setPostageFails
        ? { data: null, error: { code: '23514' } }
        : { data: { ...reserved, delivery_pence: args.p_pence, postage_code: args.p_code }, error: null };
    },
  } as unknown as SupabaseClient;
  const payments = {
    createCheckout: async (order: Row) => {
      calls.push({ checkout: order.delivery_pence });
      return { id: 'cs_1', url: 'https://pay.example/cs_1' };
    },
  } as unknown as Payments;
  const config = readConfig({
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_STORAGE_SECRET: 'sb_secret_test',
  });
  const server = createApp(config, () => member, admin, payments, undefined, {
    options: async () => [royal, fedex],
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const buy = async (extra: Row) => {
    calls.length = 0;
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/orders`, {
      method: 'POST',
      headers: { Authorization: 'Bearer buyer', 'Content-Type': 'application/json' },
      body: JSON.stringify({ listing_id: listing, request_id: randomUUID(), protection_start: true, ...extra }),
    });
    return { status: response.status, data: (await response.json()) as Row };
  };
  const errors = mock.method(console, 'error', () => {});
  try {
    // No choice, or a price that is not the one offered: refused before anything is reserved.
    assert.equal((await buy({})).status, 409);
    assert.equal((await buy({ postage_option: fedex.code, postage_pence: 1 })).status, 409);
    assert.deepEqual(calls, [], 'nothing was reserved');

    const bought = await buy({ postage_option: fedex.code, postage_pence: 932 });
    assert.deepEqual([bought.status, bought.data.checkout_url], [201, 'https://pay.example/cs_1']);
    assert.deepEqual(calls, [
      { as: 'member', rpc: 'order_action', action: 'reserve' },
      { as: 'server', rpc: 'order_set_postage', p_order: 'o1', p_code: fedex.code, p_name: fedex.name, p_pence: 932 },
      { checkout: 932 },
    ]);

    // The choice cannot be recorded: the reservation is given up and no payment page is made.
    setPostageFails = true;
    const failed = await buy({ postage_option: fedex.code, postage_pence: 932 });
    assert.equal(failed.status, 503);
    assert.match(failed.data.error, /You have not been charged/);
    assert.deepEqual(
      (calls as Row[]).map(call => call.action || call.rpc || 'checkout'),
      ['reserve', 'order_set_postage', 'cancel'],
    );

    // Someone else has just bought it: the buyer is told that, and nothing is reserved.
    setPostageFails = false;
    listingStatus = 'reserved';
    const gone = await buy({ postage_option: fedex.code, postage_pence: 932 });
    assert.deepEqual([gone.status, gone.data.error], [409, 'This item is already reserved or sold.']);
    assert.deepEqual(calls, []);

    // The same request again after an earlier try that reserved the item but stopped before the choice
    // was recorded: it is not carried on at the fixed charge. The reservation is given up.
    earlierOrder = [{ id: 'o1', buyer_id: 'b' }];
    const interrupted = await buy({ postage_option: fedex.code, postage_pence: 932 });
    assert.equal(interrupted.status, 503);
    assert.match(interrupted.data.error, /checkout was interrupted\. You have not been charged/);
    assert.deepEqual(
      (calls as Row[]).map(call => call.action || call.rpc || 'checkout'),
      ['reserve', 'cancel'],
    );
  } finally {
    errors.mock.restore();
    server.close();
  }
});

// Rule: FEE-08 (docs/rules-register.md)
test('the payment page names the postage service the buyer chose', () => {
  assert.equal(deliveryLine({ postage_name: 'Royal Mail Tracked 48' }), 'Postage: Royal Mail Tracked 48');
  // No choice was offered: the fixed charge keeps its old name.
  assert.equal(deliveryLine({ postage_name: null }), 'Tracked delivery');
  assert.equal(deliveryLine({}), 'Tracked delivery');
});
