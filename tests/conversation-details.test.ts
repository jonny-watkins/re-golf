import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describeConversations, messageSender, recordRead } from '../server/conversation-details';
import { renderEmail } from '../server/email';

type Row = Record<string, any>;
/** Just enough of the Supabase client: tables that can be read by ID. */
function fakeAdmin(tables: Record<string, Row[]>, broken = false) {
  const asked: string[] = [];
  const client = {
    from: (table: string) => {
      let rows = tables[table] || [];
      const query: Row = {
        select: (columns: string) => {
          asked.push(`${table}: ${columns}`);
          return query;
        },
        in: async (column: string, values: string[]) =>
          broken
            ? { data: null, error: { code: 'XX000' } }
            : { data: rows.filter(row => values.includes(row[column])), error: null },
        eq: (column: string, value: string) => {
          rows = rows.filter(row => row[column] === value);
          return query;
        },
        maybeSingle: async () =>
          broken ? { data: null, error: { code: 'XX000' } } : { data: rows[0] || null, error: null },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { client, asked };
}
const tables = {
  profiles: [
    { id: 'sam', display_name: 'Sam S', deleted_at: null },
    { id: 'jo', display_name: 'Jo', deleted_at: null },
    { id: 'alex', display_name: 'Alex B', deleted_at: null },
    { id: 'gone', display_name: 'Deleted member', deleted_at: '2026-12-01T00:00:00Z' },
  ],
  listings: [
    { id: 'driver', status: 'sold' },
    { id: 'putter', status: 'active' },
    { id: 'wedge', status: 'reserved' },
    { id: 'iron', status: 'archived' },
  ],
  conversations: [{ id: 'c1', buyer_id: 'jo', seller_id: 'sam' }],
};
const thread = (id: string, listing_id: string, buyer_id: string, seller_id: string) => ({
  id,
  listing_id,
  buyer_id,
  seller_id,
  listing_title: listing_id,
});

// Rule: ACC-09 (docs/rules-register.md)
test('each member of a conversation is shown the other member by display name, and whether the club is still on sale', async () => {
  const admin = fakeAdmin(tables);
  const threads = [
    thread('c1', 'driver', 'jo', 'sam'),
    thread('c2', 'driver', 'alex', 'sam'),
    thread('c3', 'putter', 'sam', 'gone'),
    thread('c4', 'wedge', 'alex', 'sam'),
    thread('c5', 'iron', 'jo', 'sam'),
    thread('c6', 'removed', 'jo', 'sam'),
  ];
  const seen = await describeConversations(admin.client, threads, 'sam');
  assert.deepEqual(
    seen.map(row => [row.id, row.other_name, row.listing_state]),
    [
      ['c1', 'Jo', 'sold'],
      ['c2', 'Alex B', 'sold'],
      ['c3', 'Deleted member', 'on sale'],
      // Reserved means someone is paying for it now: still shown as on sale until the payment is made.
      ['c4', 'Alex B', 'on sale'],
      ['c5', 'Jo', 'withdrawn'],
      ['c6', 'Jo', 'withdrawn'],
    ],
  );
  // The same conversation, seen from the other side.
  assert.equal((await describeConversations(admin.client, [threads[0]], 'jo'))[0].other_name, 'Sam S');
  // Only the display name is read about the other member: no email address or anything else.
  assert.deepEqual(
    admin.asked.filter(line => line.startsWith('profiles')),
    ['profiles: id,display_name', 'profiles: id,display_name'],
  );
  // The caller's own row is kept as it was.
  assert.equal(seen[0].listing_title, 'driver');
});

test('conversations still load when the names cannot be looked up', async () => {
  const seen = await describeConversations(
    fakeAdmin(tables, true).client,
    [thread('c1', 'driver', 'jo', 'sam')],
    'sam',
  );
  assert.deepEqual([seen[0].id, seen[0].other_name, seen[0].listing_state], ['c1', '', undefined]);
  assert.deepEqual(await describeConversations(null, [thread('c1', 'driver', 'jo', 'sam')], 'sam'), [
    thread('c1', 'driver', 'jo', 'sam'),
  ]);
});

test('a new-message email names who wrote and links to the conversation', async () => {
  const admin = fakeAdmin(tables);
  assert.equal(await messageSender(admin.client, 'c1', 'sam'), 'Jo');
  assert.equal(await messageSender(admin.client, 'c1', 'jo'), 'Sam S');
  // Someone who is not in the conversation, a missing conversation, or a failed lookup: no name, and never an error.
  assert.equal(await messageSender(admin.client, 'c1', 'alex'), '');
  assert.equal(await messageSender(admin.client, 'nope', 'sam'), '');
  assert.equal(await messageSender(fakeAdmin(tables, true).client, 'c1', 'sam'), '');

  const origin = 'https://relofted.example';
  const named = renderEmail('new_message', { title: 'Ping G430', conversation_id: 'c1', from_name: 'Jo' }, origin)!;
  assert.equal(named.subject, 'New message from Jo about Ping G430');
  assert.match(named.text, /Jo has sent you a message about Ping G430\./);
  assert.match(named.text, /https:\/\/relofted\.example\/\?conversation=c1/);
  // An email queued without a name still reads properly.
  const plain = renderEmail('new_message', { title: 'Ping G430', conversation_id: 'c1' }, origin)!;
  assert.equal(plain.subject, 'New message about Ping G430');
  assert.match(plain.text, /You have a new message about Ping G430\./);
});

test("reading a conversation records the reader's place with a plain update, or an insert the first time", async () => {
  // The database lets a member change only `last_read_id`, so a combined insert-or-update is refused.
  const calls: string[] = [];
  const db = (existing: boolean, fails = false) =>
    ({
      from: () => {
        const query: Row = {
          upsert: () => {
            throw new Error('a combined insert-or-update is refused by the database');
          },
          update: (values: Row) => {
            calls.push('update ' + JSON.stringify(values));
            return query;
          },
          eq: () => query,
          select: async () =>
            fails ? { data: null, error: { code: '42501' } } : { data: existing ? [{}] : [], error: null },
          insert: async (values: Row) => {
            calls.push('insert ' + JSON.stringify(values));
            return { error: null };
          },
        };
        return query;
      },
    }) as unknown as SupabaseClient;
  assert.equal(await recordRead(db(true), 'c1', 'sam', 7), true);
  assert.deepEqual(calls, ['update {"last_read_id":7}']);
  calls.length = 0;
  assert.equal(await recordRead(db(false), 'c1', 'sam', 7), true);
  assert.deepEqual(calls, [
    'update {"last_read_id":7}',
    'insert {"conversation_id":"c1","user_id":"sam","last_read_id":7}',
  ]);
  // A failure is reported, never thrown: the messages must still be shown.
  assert.equal(await recordRead(db(true, true), 'c1', 'sam', 7), false);
});
