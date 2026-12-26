import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import type { Payments } from '../server/payments';
import { sellerPostage, sellerReceives } from '../shared/seller-postage';

type Row = Record<string, any>;
const order = '8e27ba35-a677-451e-9044-8867be143c27';

// Rule: FEE-09 (docs/rules-register.md)
test('the seller is shown what they will really receive, and how the parcel is to be posted', () => {
  const sold = {
    item_pence: 10000,
    delivery_pence: 932,
    partial_item_pence: null,
    postage_name: null as string | null,
  };
  // The seller arranges postage: they are paid it.
  assert.equal(sellerPostage(sold), 'own');
  assert.equal(sellerReceives(sold), 'You receive £109.32 (item £100.00 + postage £9.32)');
  // The buyer chose a service and the label is not bought yet.
  assert.equal(sellerPostage({ ...sold, postage_name: 'FedEx Domestic' }), 'preparing');
  // Relofted bought the label: the item price only.
  const labelled = { ...sold, postage_name: 'FedEx Domestic', label_at: '2026-12-26T09:00:00Z' };
  assert.equal(sellerPostage(labelled), 'label');
  assert.equal(sellerReceives(labelled), 'You receive £100.00 (the item price; Relofted has paid the postage)');
  assert.equal(
    sellerReceives({ ...labelled, partial_item_pence: 2500 }),
    'You receive £75.00 (item £100.00 − partial refund £25.00; Relofted has paid the postage)',
  );
  assert.equal(
    sellerReceives({ ...sold, partial_item_pence: 2500 }),
    'You receive £84.32 (item £100.00 + postage £9.32 − partial refund £25.00)',
  );
  // A cancelled label is no label.
  assert.equal(sellerPostage({ ...labelled, label_cancelled_at: '2026-12-26T10:00:00Z' }), 'preparing');
});

// Rule: ORD-18 (docs/rules-register.md)
test('only the seller can download the label, and only until the parcel is posted', async () => {
  let asUser = 'seller';
  let stored: Row | null = {
    status: 'paid',
    label_parcel: 77,
    label_tracking: 'FedEx 123456789012',
    label_cancelled_at: null,
  };
  const calls: Row[] = [];
  const fetched: number[] = [];
  // Row-level security shows an order to its buyer and seller only.
  const member = {
    from: () => {
      const query: Row = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({
          data: asUser === 'stranger' ? null : { id: order, seller_id: 'seller' },
          error: null,
        }),
      };
      return query;
    },
    rpc: async (name: string, args: Row) => {
      calls.push({ rpc: name, ...args });
      return { data: { id: order, status: 'dispatched' }, error: null };
    },
  };
  const client = {
    ...member,
    auth: {
      getUser: async () => ({
        data: { user: { id: asUser, email_confirmed_at: '2026-01-01T00:00:00Z' } as User },
        error: null,
      }),
    },
  } as unknown as SupabaseClient;
  const admin = {
    from: () => {
      const query: Row = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: stored, error: null }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
  const config = readConfig({
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_STORAGE_SECRET: 'sb_secret_test',
  });
  const server = createApp(config, () => client, admin, {} as Payments, undefined, {
    labelPdf: async (parcel: number) => (fetched.push(parcel), Buffer.from('%PDF-made-up')),
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/orders/${order}`;
  const headers = { Authorization: 'Bearer made-up', 'Content-Type': 'application/json' };
  const label = () => fetch(`${base}/label`, { headers });
  const dispatch = async (body: Row) => {
    calls.length = 0;
    return (await fetch(`${base}/dispatch`, { method: 'POST', headers, body: JSON.stringify(body) })).status;
  };
  try {
    const pdf = await label();
    assert.deepEqual(
      [pdf.status, pdf.headers.get('content-type'), pdf.headers.get('cache-control'), await pdf.text()],
      [200, 'application/pdf', 'private, no-store', '%PDF-made-up'],
    );
    assert.match(pdf.headers.get('content-disposition') || '', /attachment; filename="relofted-postage-label.pdf"/);
    assert.deepEqual(fetched, [77]);

    // The buyer of the order, and anyone else, gets nothing.
    for (const other of ['buyer', 'stranger']) {
      asUser = other;
      assert.equal((await label()).status, 404, other);
    }
    asUser = 'seller';
    // Posted already, cancelled, or no label: no download.
    for (const change of [{ status: 'dispatched' }, { label_cancelled_at: '2026-12-26' }, { label_parcel: null }]) {
      const before: Row | null = stored;
      stored = { ...stored, ...change };
      assert.equal((await label()).status, 404, JSON.stringify(change));
      stored = before;
    }
    assert.deepEqual(fetched, [77], 'the carrier was asked only for the seller');

    // Marking as posted with nothing typed uses the label's own tracking number.
    assert.equal(await dispatch({}), 200);
    assert.deepEqual(calls, [
      { rpc: 'order_action', p_action: 'dispatch', p_order: order, p_text: 'FedEx 123456789012' },
    ]);
    // What the seller typed wins; and without a label nothing is filled in (the database then asks for it).
    await dispatch({ text: 'Royal Mail AB123456789GB' });
    assert.equal(calls[0].p_text, 'Royal Mail AB123456789GB');
    stored = { ...stored, label_parcel: null, label_tracking: null };
    await dispatch({});
    assert.equal(calls[0].p_text, null);
  } finally {
    server.close();
  }
});
