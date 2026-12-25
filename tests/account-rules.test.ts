import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { closeAccount } from '../server/account';
import { requirePrivateSeller } from '../server/compliance';
import { flushErrorReports, startErrorMonitor, stopErrorMonitor } from '../server/error-monitor';

type Row = Record<string, unknown>;

/** A stand-in database client: every query on a table answers with that table's rows, and writes are recorded. */
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const writes: string[] = [];
  const from = (table: string) => {
    const rows = tables[table] || [];
    const query: Row = {};
    for (const method of ['select', 'eq', 'in', 'or', 'limit']) query[method] = () => query;
    for (const method of ['update', 'delete', 'insert', 'upsert'])
      query[method] = () => {
        writes.push(`${method} ${table}`);
        return query;
      };
    query.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    query.then = (resolve: (value: unknown) => void) =>
      resolve(failing.includes(table) ? { data: null, error: { code: 'XX000' } } : { data: rows, error: null });
    return query;
  };
  const rpc = async (name: string) => {
    writes.push(`rpc ${name}`);
    return { data: new Date().toISOString(), error: null };
  };
  const auth = {
    admin: {
      updateUserById: async () => {
        writes.push('auth updateUserById');
        return { data: null, error: null };
      },
    },
  };
  return { client: { from, rpc, auth } as unknown as SupabaseClient, writes };
}

test('an account cannot be deleted while it has an order in progress (ACC-05)', async () => {
  const member = '11111111-1111-4111-8111-111111111111';
  const busy = fakeDb({ orders: [{ id: 'o1', status: 'dispatched', funds: 'held' }] });
  await assert.rejects(
    closeAccount(busy.client, member, null),
    (error: Error & { status?: number }) => error.status === 409 && /order in progress/.test(error.message),
  );
  assert.deepEqual(busy.writes, [], 'nothing is changed when the deletion is refused');

  // With no order under way the account is closed: the profile is marked deleted first.
  const free = fakeDb({ orders: [] });
  await closeAccount(free.client, member, null);
  assert.equal(free.writes[0], 'update profiles');
  assert.equal(free.writes.at(-1), 'auth updateUserById');
});

// Rule: ACC-05 (docs/rules-register.md)
test('if part of deleting an account fails, the rest still happens and the owner is told', async () => {
  const reported: string[] = [];
  startErrorMonitor({
    endpoint: 'https://monitor.invalid/',
    key: 'made-up',
    release: '',
    site: 'test',
    send: async (_url, init) => {
      reported.push(JSON.parse(String(init?.body).split('\n')[2]).tags.what);
      return new Response('{}');
    },
  });
  const logged = console.error;
  console.error = () => {};
  try {
    const member = '11111111-1111-4111-8111-111111111111';
    const db = fakeDb({ orders: [] }, ['seller_addresses', 'favourites']);
    await closeAccount(db.client, member, null);
    await flushErrorReports();
    // The sign-in details are still removed, so the account is closed.
    assert.equal(db.writes.at(-1), 'auth updateUserById');
    assert.deepEqual(reported.sort(), [
      'Account deletion left something behind: saved items',
      'Account deletion left something behind: sending address',
    ]);
    // Nothing about the member is in the report.
    assert.ok(reported.every(text => !text.includes(member)));
  } finally {
    console.error = logged;
    stopErrorMonitor();
  }
});

test('a first listing needs the private-seller confirmation, which is asked for once (LIST-09)', async () => {
  const user = { id: '11111111-1111-4111-8111-111111111111' } as User;
  const refused = (error: Error & { status?: number }) =>
    error.status === 409 && /private individual, not as a business/.test(error.message);

  const fresh = fakeDb({ profiles: [{ private_seller_at: null }] });
  await assert.rejects(requirePrivateSeller(fresh.client, user, { name: 'G430' }), refused);
  await assert.rejects(requirePrivateSeller(fresh.client, user, { private_seller: 'yes' }), refused);
  assert.deepEqual(fresh.writes, [], 'nothing is recorded until the seller confirms');
  await requirePrivateSeller(fresh.client, user, { private_seller: true });
  assert.deepEqual(fresh.writes, ['rpc confirm_private_seller']);

  // A seller who has already confirmed is not asked again.
  const confirmed = fakeDb({ profiles: [{ private_seller_at: '2026-11-20T10:00:00Z' }] });
  await requirePrivateSeller(confirmed.client, user, { name: 'G430' });
  assert.deepEqual(confirmed.writes, []);
});
