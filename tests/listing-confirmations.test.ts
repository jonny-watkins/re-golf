import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { listingSaveError } from '../server/listing-errors';

// Rules: LIST-09, LIST-11 (docs/rules-register.md)
test('database: a member cannot list without both confirmations, and cannot choose the time of one', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111';
  const insert = (name: string, confirmed: string | null) =>
    db.query(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location,genuine_confirmed_at) values($1,$2,'Ping','Putters','Good',5000,'Leeds',$3)",
      [seller, name, confirmed],
    );
  const refusal = (attempt: Promise<unknown>) =>
    attempt.then(
      () => null,
      error => error as { code?: string; message?: string },
    );
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await db.query("insert into auth.users values($1,'{}',now())", [seller]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [seller]);
    await db.exec('set role authenticated');

    // 1. Not yet confirmed as a private seller: refused, in words the server can pass on.
    const noSeller = await refusal(insert('No seller confirmation', '2026-12-01T00:00:00Z'));
    assert.equal(noSeller?.code, '23514');
    assert.match(
      noSeller?.message || '',
      /^Confirm that you are selling your own golf equipment as a private individual/,
    );
    const shown = listingSaveError(noSeller!, 'fallback');
    assert.deepEqual([shown.status, shown.message], [409, noSeller!.message]);

    // 2. A private seller, but the item is not confirmed genuine and undamaged: refused.
    await db.query('select public.confirm_private_seller()');
    const noGenuine = await refusal(insert('No genuine confirmation', null));
    assert.equal(noGenuine?.code, '23514');
    assert.match(noGenuine?.message || '', /^Confirm that the item is genuine, not a replica/);
    assert.equal(listingSaveError(noGenuine!, 'fallback').status, 409);

    // 3. Both given: accepted, and the database sets the time, whatever time the member sent.
    await insert('Both', '2020-01-01T00:00:00Z');
    await db.exec('reset role');
    const rows = (
      await db.query<{ name: string; recent: boolean }>(
        "select name, genuine_confirmed_at > now() - interval '1 minute' as recent from public.listings",
      )
    ).rows;
    assert.deepEqual(rows, [{ name: 'Both', recent: true }]);

    // 4. The server's own key (support tools, test set-up) is not a member listing an item.
    await db.exec('reset role');
    await insert('Server key', null);
  } finally {
    await db.close();
  }
});
