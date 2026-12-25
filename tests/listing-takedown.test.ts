import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Rule: LIST-12 (docs/rules-register.md)
test('database: a listing taken off sale cannot be put back on sale by its seller', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111';
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await db.query("insert into auth.users values($1,'{}',now())", [seller]);
    const listed = await db.query<{ id: string }>(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'Putter','Ping','Putters','Good',5000,'Leeds') returning id",
      [seller],
    );
    const id = listed.rows[0].id;
    const status = async () =>
      (await db.query<{ status: string }>('select status from public.listings where id=$1', [id])).rows[0].status;
    const asSeller = async (sql: string) => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [seller]);
      await db.exec('set role authenticated');
      try {
        await db.query(sql, [id]);
      } finally {
        await db.exec('reset role');
      }
    };

    // The seller can still take their own listing off sale.
    await asSeller("update public.listings set status='archived' where id=$1");
    assert.equal(await status(), 'archived');
    // Neither they, nor a seller whose listing support removed, can put it back.
    await assert.rejects(
      asSeller("update public.listings set status='active' where id=$1"),
      /taken off sale cannot be put back/,
    );
    assert.equal(await status(), 'archived');
    // Editing the words of an archived listing is unaffected.
    await asSeller("update public.listings set description='Still mine' where id=$1");
    // The database's own order functions, which do not run as a member, can still change the status.
    await db.query("update public.listings set status='active' where id=$1", [id]);
    assert.equal(await status(), 'active');
  } finally {
    await db.close();
  }
});
