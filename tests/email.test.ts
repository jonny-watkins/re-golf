import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { renderEmail, sendPendingEmails, undeliverable } from '../server/email';
import { readConfig } from '../server/config';

const origin = 'https://relofted.example';
const data = {
  order_id: 'o-1',
  title: 'Ping G430',
  total_pence: 11165,
  seller_pence: 10595,
  tracking: 'Royal Mail RM123456789GB',
  dispatch_by: '2026-11-22T15:36:00Z',
  release_at: '2026-11-24T10:00:00Z',
  conversation_id: 'c-1',
  return_by: '2026-11-27T10:00:00Z',
  return_tracking: 'Evri H00ABC123456',
  offer_pence: 2000,
  partial_refund_pence: 2114,
};
const templates = [
  'order_paid',
  'order_sold',
  'order_posted',
  'order_check',
  'order_delivered',
  'order_completed',
  'order_paid_out',
  'order_issue',
  'return_requested',
  'return_posted',
  'return_label',
  'partial_offered',
  'partial_declined',
  'partial_accepted_buyer',
  'partial_accepted_seller',
  'partial_refunded',
  'return_expired',
  'order_refunding',
  'order_refunded',
  'order_cancelled',
  'dispute_lost',
  'new_message',
];

test('every queued template renders a subject, the item, and a link back to the site', () => {
  for (const template of templates) {
    const email = renderEmail(template, data, origin);
    assert.ok(email, template);
    assert.match(email.subject, /Ping G430/, template);
    assert.ok(email.text.includes(origin) && email.text.includes('Relofted'), template);
    assert.ok(!/undefined|NaN|Invalid Date|\[object/.test(email.subject + email.text), `${template}: ${email.text}`);
  }
  assert.equal(renderEmail('nonsense', data, origin), null);
  const sold = renderEmail('order_sold', data, origin)!;
  assert.match(sold.subject, /post it by Sunday 22 November/);
  assert.match(sold.text, /You will receive £105\.95/);
  assert.match(sold.text, /\?order=o-1/);
  assert.match(renderEmail('order_paid', data, origin)!.text, /You paid £111\.65/);
  assert.match(renderEmail('order_posted', data, origin)!.text, /Tracking: Royal Mail RM123456789GB/);
  assert.match(renderEmail('return_requested', data, origin)!.subject, /back by Friday 27 November/);
  assert.match(renderEmail('return_posted', data, origin)!.text, /Tracking: Evri H00ABC123456/);
  assert.match(renderEmail('partial_offered', data, origin)!.text, /partial refund of £20\.00/);
  assert.match(renderEmail('partial_accepted_buyer', data, origin)!.text, /£21\.14 is being refunded/);
});

test('email settings are all-or-nothing', () => {
  const base = {
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_STORAGE_SECRET: 'sb_secret_test',
  };
  assert.equal(readConfig(base).emailApiKey, '');
  assert.throws(() => readConfig({ ...base, EMAIL_API_KEY: 're_123' }), /both EMAIL_API_KEY and EMAIL_FROM/);
  assert.throws(() => readConfig({ ...base, EMAIL_API_KEY: 're_123', EMAIL_FROM: 'not an address' }), /EMAIL_FROM/);
  assert.throws(
    () => readConfig({ EMAIL_API_KEY: 're_123', EMAIL_FROM: 'orders@relofted.example' }),
    /SUPABASE_SECRET_KEY/,
  );
  assert.equal(
    readConfig({ ...base, EMAIL_API_KEY: 're_123', EMAIL_FROM: 'Relofted <orders@relofted.example>' }).emailFrom,
    'Relofted <orders@relofted.example>',
  );
});

test('the queue sends once, drops stale or unsendable emails, and gives up on repeated failure', async () => {
  const now = new Date().toISOString(),
    old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const rows: Record<string, any>[] = [
    { id: 1, user_id: 'seller', template: 'order_sold', data, created_at: now, attempts: 0, sent_at: null },
    { id: 2, user_id: 'buyer', template: 'order_paid', data, created_at: old, attempts: 0, sent_at: null },
    { id: 3, user_id: 'deleted', template: 'new_message', data, created_at: now, attempts: 0, sent_at: null },
    { id: 4, user_id: 'bounces', template: 'order_posted', data, created_at: now, attempts: 0, sent_at: null },
    { id: 5, user_id: 'bounces', template: 'order_refunded', data, created_at: now, attempts: 4, sent_at: null },
    { id: 6, user_id: 'seller', template: 'mystery', data, created_at: now, attempts: 0, sent_at: null },
    { id: 7, user_id: 'seller', template: 'order_paid_out', data, created_at: now, attempts: 0, sent_at: now },
    { id: 8, user_id: 'robot', template: 'order_paid', data, created_at: now, attempts: 0, sent_at: null },
    // An email whose details are incomplete cannot be written. It must not stop the emails after it.
    { id: 9, user_id: 'seller', template: 'order_paid', data: {}, created_at: now, attempts: 0, sent_at: null },
    { id: 10, user_id: 'seller', template: 'order_paid', data: {}, created_at: now, attempts: 4, sent_at: null },
    { id: 11, user_id: 'buyer', template: 'order_posted', data, created_at: now, attempts: 0, sent_at: null },
  ];
  const emails: Record<string, string> = {
    seller: 'seller@golfmail.co.uk',
    buyer: 'buyer@golfmail.co.uk',
    deleted: 'deleted-x@deleted.invalid',
    bounces: 'bounces@golfmail.co.uk',
    // Automated checks sign up with reserved example addresses, which must never be emailed.
    robot: 'orders-test-1234@example.com',
  };
  const claims: unknown[] = [];
  let claimError: { code: string } | null = null;
  const admin = {
    // The database hands over the unsent emails and marks each as taken, in one step.
    rpc: async (name: string, args: unknown) => {
      claims.push([name, args]);
      if (claimError) return { data: null, error: claimError };
      const taken = rows.filter(row => !row.sent_at && !row.claimed_at);
      for (const row of taken) row.claimed_at = now;
      // Not promised in any order: the server sorts them.
      return { data: [...taken].reverse(), error: null };
    },
    from: (table: string) => {
      // The sender of a new message is looked up by name; here the conversation is not found, so no name is added.
      if (table !== 'email_outbox') {
        const lookup: Record<string, any> = {
          select: () => lookup,
          eq: () => lookup,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return lookup;
      }
      let update: Record<string, unknown> | undefined;
      const query: Record<string, any> = {
        select: () => query,
        order: () => query,
        is: () => query,
        limit: async () => ({ data: rows.filter(row => !row.sent_at), error: null }),
        update: (values: Record<string, unknown>) => {
          update = values;
          return query;
        },
        eq: async (_key: string, id: number) => {
          Object.assign(
            rows.find(row => row.id === id)!,
            update,
          );
          return { error: null };
        },
      };
      return query;
    },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: emails[id] } }, error: null }) } },
  } as unknown as SupabaseClient;
  const sent: string[] = [];
  const send = async (message: { to: string; subject: string }) => {
    if (message.to.startsWith('bounces')) throw new Error('Email provider returned 500');
    sent.push(`${message.to}: ${message.subject}`);
  };
  assert.deepEqual(await sendPendingEmails(admin, send, origin), { sent: 2, dropped: 4, failed: 4 });
  assert.equal(sent[0], 'seller@golfmail.co.uk: You sold Ping G430: post it by Sunday 22 November at 15:36');
  assert.match(sent[1], /^buyer@golfmail\.co\.uk: /);
  const state = Object.fromEntries(
    rows.map(row => [row.id, `${row.sent_at ? 'done' : 'queued'}${row.last_error ? ' (' + row.last_error + ')' : ''}`]),
  );
  assert.deepEqual(state, {
    1: 'done',
    2: 'done (expired)',
    3: 'done (no address)',
    4: 'queued (Email provider returned 500)',
    5: 'done (gave up: Email provider returned 500)',
    6: 'done (unknown template)',
    7: 'done',
    8: 'done (no address)',
    9: 'queued (Invalid time value)',
    10: 'done (gave up: Invalid time value)',
    11: 'done',
  });
  for (const address of ['a@example.com', 'a@EXAMPLE.org', 'x@deleted.invalid', 'a@shop.test', 'a@localhost'])
    assert.equal(undeliverable(address), true, address);
  for (const address of ['a@gmail.com', 'a@relofted.co.uk', 'example.com@outlook.com', 'a@contest.co.uk'])
    assert.equal(undeliverable(address), false, address);
  assert.equal(rows[3].attempts, 1);
  // Taken through the database's claim, oldest first, so two runs can never send the same email.
  assert.deepEqual(claims, [['email_claim', { p_limit: 50 }]]);
  assert.equal(sent.length, 2);
  // The email that failed was handed back, so the next run tries it again; it is not sent twice.
  assert.equal(rows[3].claimed_at, null);
  assert.deepEqual(await sendPendingEmails(admin, send, origin), { sent: 0, dropped: 0, failed: 2 });
  assert.equal(rows[3].attempts, 2);
  // A database without the claim (the migration not yet applied) still sends, the old way.
  claimError = { code: 'PGRST202' };
  assert.deepEqual(await sendPendingEmails(admin, send, origin), { sent: 0, dropped: 0, failed: 2 });
  assert.equal(rows[3].attempts, 3);
  // Running again sends nothing twice; only the retry is attempted.
  assert.deepEqual(await sendPendingEmails(admin, send, origin), { sent: 0, dropped: 0, failed: 2 });
  assert.equal(sent.length, 2);
});
