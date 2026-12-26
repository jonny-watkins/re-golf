import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { requireGenuine, withoutDeclaration } from '../server/compliance';

// Rule: LIST-11 (docs/rules-register.md)
test('a new listing is refused until the seller confirms the item is genuine and not damaged', () => {
  const refused = (error: Error & { status?: number }) =>
    error.status === 409 && /genuine, not a replica/.test(error.message) && /cosmetic/.test(error.message);
  for (const body of [{ name: 'G430' }, { genuine_undamaged: false }, { genuine_undamaged: 'yes' }, null, 'G430'])
    assert.throws(() => requireGenuine(body), refused, JSON.stringify(body));
  const before = Date.now();
  const at = requireGenuine({ name: 'G430', genuine_undamaged: true });
  // The time the seller confirmed is returned, to be kept on the listing.
  assert.ok(Date.parse(at) >= before && Date.parse(at) <= Date.now());
  // Neither declaration is part of the listing's own fields.
  assert.deepEqual(withoutDeclaration({ name: 'G430', private_seller: true, genuine_undamaged: true }), {
    name: 'G430',
  });
});

// Rule: LIST-11 (docs/rules-register.md)
test('database: the time of the confirmation is kept on the listing, and older listings and the previous release still work', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111';
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    // Up to, not including, the later change that makes the confirmation a rule of the database
    // (tests/listing-confirmations.test.ts): this test is about the column arriving.
    const files = (await readdir(folder))
      .filter(name => !/listing_photos|harden_function|listing_confirmations/.test(name))
      .sort();
    const change = files.findIndex(name => /listing_declaration/.test(name));
    assert.ok(change > 0, 'the migration exists');
    for (const file of files.slice(0, change)) await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await db.query("insert into auth.users values($1,'{}',now())", [seller]);
    await db.query(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'Old','Ping','Putters','Good',5000,'Leeds')",
      [seller],
    );
    for (const file of files.slice(change)) await db.exec(await readFile(new URL(file, folder), 'utf8'));

    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [seller]);
    await db.exec('set role authenticated');
    // As the server saves it: the seller's own access, with the time of the confirmation.
    await db.query(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location,genuine_confirmed_at) values($1,'New','Ping','Putters','Good',5000,'Leeds',now())",
      [seller],
    );
    // As the previous release saves it: without the new column. Still accepted, so going back is safe.
    await db.query(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'Previous release','Ping','Putters','Good',5000,'Leeds')",
      [seller],
    );
    // Once given, the confirmation cannot be changed or removed by the seller.
    await assert.rejects(
      db.query("update public.listings set genuine_confirmed_at = null where name = 'New'"),
      /permission denied/,
    );
    await db.exec('reset role');
    const rows = (
      await db.query<{ name: string; confirmed: boolean }>(
        'select name, genuine_confirmed_at is not null as confirmed from public.listings order by name',
      )
    ).rows;
    assert.deepEqual(rows, [
      { name: 'New', confirmed: true },
      { name: 'Old', confirmed: false },
      { name: 'Previous release', confirmed: false },
    ]);
  } finally {
    await db.close();
  }
});
