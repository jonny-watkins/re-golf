import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('database: a queued email is handed to one sending run at a time', async () => {
  const db = new PGlite();
  const member = '11111111-1111-4111-8111-111111111111';
  const claim = async (limit = 50) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ id: number }>('select id from public.email_claim($1) order by id', [limit])).rows.map(
      row => Number(row.id),
    );
  };
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await db.exec('reset role; delete from public.email_outbox');
    for (let n = 0; n < 4; n++)
      await db.query("insert into public.email_outbox(user_id,template) values($1,'order_paid')", [member]);
    const ids = (await db.query<{ id: number }>('select id from public.email_outbox order by id')).rows.map(row =>
      Number(row.id),
    );
    await db.query('update public.email_outbox set sent_at=now() where id=$1', [ids[3]]);

    // The first run takes the oldest unsent emails, up to its limit. A second run, started while the
    // first is still sending, gets only what the first did not take: never the same email twice.
    assert.deepEqual(await claim(2), ids.slice(0, 2));
    assert.deepEqual(await claim(), [ids[2]]);
    assert.deepEqual(await claim(), []);

    // An email that failed is handed back (the server clears the claim) and is taken by the next run.
    await db.exec('reset role');
    await db.query('update public.email_outbox set claimed_at=null, attempts=1 where id=$1', [ids[0]]);
    assert.deepEqual(await claim(), [ids[0]]);

    // A run that died while sending does not hold its emails for ever: after ten minutes they are free.
    await db.exec("reset role; update public.email_outbox set claimed_at=now()-interval '11 minutes'");
    assert.deepEqual(await claim(), ids.slice(0, 3));

    // Members cannot use it.
    await db.exec('reset role; set role authenticated');
    await assert.rejects(db.query('select public.email_claim(5)'), /permission denied/);
  } finally {
    await db.exec('reset role').catch(() => {});
    await db.close();
  }
});
