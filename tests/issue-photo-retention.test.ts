import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { retentionDays, runRetention } from '../server/retention';

function fakeAdmin(tables: Record<string, Record<string, any>[]>, storageFails = false) {
  const removed: string[] = [];
  const admin = {
    rpc: async () => ({ data: 0, error: null }),
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          assert.equal(bucket, 'listing-photos');
          if (storageFails) return { data: null, error: { message: 'storage is down' } };
          removed.push(...paths);
          return { data: [], error: null };
        },
      }),
    },
    from: (table: string) => {
      let rows = tables[table] || [];
      let deleting = false;
      const query: Record<string, any> = {
        select: () => query,
        delete: () => {
          deleting = true;
          return query;
        },
        in: (key: string, values: unknown[]) => {
          rows = rows.filter(row => values.includes(row[key]));
          return query;
        },
        lt: (key: string, value: string) => {
          rows = rows.filter(row => row[key] !== null && row[key] < value);
          return query;
        },
        limit: () => query,
        then: (resolve: (value: unknown) => void) => {
          if (deleting) tables[table] = (tables[table] ?? []).filter(row => !rows.includes(row));
          resolve({ data: rows, error: null });
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { admin, removed };
}

const now = Date.parse('2027-12-31T12:00:00Z');
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
const sample = () => ({
  orders: [
    { id: 'settled-long-ago', status: 'completed', updated_at: daysAgo(181) },
    { id: 'refunded-long-ago', status: 'cancelled', updated_at: daysAgo(400) },
    { id: 'settled-recently', status: 'completed', updated_at: daysAgo(179) },
    { id: 'still-open', status: 'disputed', updated_at: daysAgo(300) },
  ],
  order_issue_photos: [
    { id: 'p1', order_id: 'settled-long-ago', created_at: daysAgo(200) },
    { id: 'p2', order_id: 'settled-long-ago', created_at: daysAgo(199) },
    { id: 'p3', order_id: 'refunded-long-ago', created_at: daysAgo(410) },
    { id: 'p4', order_id: 'settled-recently', created_at: daysAgo(190) },
    { id: 'p5', order_id: 'still-open', created_at: daysAgo(300) },
  ],
});

// Rule: ACC-10 (docs/rules-register.md)
test('photos of a reported problem are deleted 180 days after the order is settled, files and records', async () => {
  assert.equal(retentionDays.issuePhoto, 180, 'the period the owner decided, as the privacy notice says');
  const tables = sample();
  const { admin, removed } = fakeAdmin(tables);
  const result = await runRetention(admin, now);
  assert.equal(result.issuePhotos, 3);
  assert.deepEqual(removed.sort(), [
    'issues/refunded-long-ago/p3.webp',
    'issues/settled-long-ago/p1.webp',
    'issues/settled-long-ago/p2.webp',
  ]);
  // Kept: an order settled less than 180 days ago, and one whose problem is still open however old.
  assert.deepEqual(
    tables.order_issue_photos.map(row => row.id),
    ['p4', 'p5'],
  );
  assert.equal(tables.orders.length, 4, 'orders are never deleted');
  assert.equal((await runRetention(admin, now)).issuePhotos, 0, 'running again removes nothing more');
});

// Rule: ACC-10 (docs/rules-register.md)
test('if the stored files cannot be removed, the records are kept so the clean-up is tried again', async () => {
  const tables = sample();
  const { admin } = fakeAdmin(tables, true);
  await assert.rejects(runRetention(admin, now), /Problem photo clean-up failed/);
  assert.equal(tables.order_issue_photos.length, 5);
});
