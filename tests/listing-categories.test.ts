import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { categories, isClub, listingInput } from '../shared/listings';
import { parcelForCategory, parcelSizes } from '../shared/parcels';
import { listingSaveError } from '../server/listing-errors';

const club = {
  name: 'G430',
  brand: 'Ping',
  category: 'Drivers',
  condition: 'Good',
  price_pence: 12000,
  location: 'Leeds',
};
const balls = { ...club, name: 'Pro V1, one dozen', brand: 'Titleist', category: 'Balls', price_pence: 2500 };

// Rule: LIST-03 (docs/rules-register.md)
test('clubs, golf balls and small accessories can be listed; bags and anything else cannot', () => {
  assert.deepEqual([...categories], ['Drivers', 'Irons', 'Putters', 'Wedges', 'Woods', 'Balls', 'Accessories']);
  for (const category of categories) assert.ok(listingInput.safeParse({ ...club, category }).success, category);
  for (const category of ['Bags & gear', 'Bags', 'Trolleys', 'Clothing', 'Shoes', 'Cars'])
    assert.equal(listingInput.safeParse({ ...club, category }).success, false, category);
});

// Rule: LIST-05 (docs/rules-register.md)
test('handedness, shaft flex and loft are for clubs only', () => {
  assert.deepEqual(['Drivers', 'Balls', 'Accessories', 'Bags & gear'].map(isClub), [true, false, false, false]);
  assert.ok(listingInput.safeParse({ ...club, handedness: 'Left', shaft_flex: 'Stiff', loft: 10.5 }).success);
  assert.ok(listingInput.safeParse(balls).success);
  for (const detail of [{ handedness: 'Left' }, { shaft_flex: 'Stiff' }, { loft: 10.5 }]) {
    const refused = listingInput.safeParse({ ...balls, ...detail });
    assert.equal(refused.success, false, JSON.stringify(detail));
    assert.match(JSON.stringify(refused.error?.issues), /only for clubs/);
  }
});

// Rule: LIST-08 (docs/rules-register.md)
test('balls and accessories go in a small box; a club cannot', () => {
  assert.equal(parcelForCategory('Balls'), 'small');
  assert.equal(parcelForCategory('Accessories'), 'small');
  assert.equal(parcelForCategory('Putters'), 'club');
  assert.ok(parcelSizes.small.lengthCm < parcelSizes.club.lengthCm);
  // A seller with a lot of balls may choose a bigger box.
  assert.ok(listingInput.safeParse({ ...balls, parcel_size: 'set' }).success);
  const refused = listingInput.safeParse({ ...club, parcel_size: 'small' });
  assert.equal(refused.success, false);
  assert.match(JSON.stringify(refused.error?.issues), /too small for a club/);
});

// Rules: LIST-03, LIST-08 (docs/rules-register.md)
test('database: the new categories are accepted, bags are refused, and listings from before stay readable', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111';
  const insert = (category: string, parcel = 'club') =>
    db.query(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location,parcel_size) values($1,'Item','Brand',$2,'Good',5000,'Leeds',$3) returning id",
      [seller, category, parcel],
    );
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    const files = (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort();
    const change = files.findIndex(name => /listing_categories/.test(name));
    assert.ok(change > 0, 'the migration exists');
    for (const file of files.slice(0, change)) await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await db.query("insert into auth.users values($1,'{}',now())", [seller]);
    // Before the change: a bag can be listed, balls cannot.
    const bag = (await insert('Bags & gear', 'set')).rows[0] as { id: string };
    await assert.rejects(insert('Balls'), /check constraint/);

    for (const file of files.slice(change)) await db.exec(await readFile(new URL(file, folder), 'utf8'));
    await insert('Balls', 'small');
    await insert('Accessories', 'small');
    await assert.rejects(insert('Trolleys'), /check constraint/);
    await assert.rejects(insert('Drivers', 'huge'), /check constraint/);
    // No new bag, by a new listing or by changing an existing one.
    await assert.rejects(insert('Bags & gear', 'set'), /can no longer be listed/);
    const driver = (await insert('Drivers', 'long')).rows[0] as { id: string };
    await assert.rejects(
      db.query("update public.listings set category='Bags & gear' where id=$1", [driver.id]),
      /can no longer be listed/,
    );
    // The bag listed before is still there, and can still be changed in other ways and moved to a category that is allowed.
    await db.query("update public.listings set price_pence=4000, status='archived' where id=$1", [bag.id]);
    assert.deepEqual((await db.query('select category,price_pence from public.listings where id=$1', [bag.id])).rows, [
      { category: 'Bags & gear', price_pence: 4000 },
    ]);
    await db.query("update public.listings set category='Accessories' where id=$1", [bag.id]);
  } finally {
    await db.close();
  }
});

// Rule: LIST-03 (docs/rules-register.md)
test('a listing the database refuses gets a message the seller can act on', () => {
  const fallback = 'Your listing could not be saved. Please try again.';
  const told = (error: { code?: string; message?: string }) => {
    const failure = listingSaveError(error, fallback);
    return [failure.status, failure.message];
  };
  // A database that has not had the update yet does not know the new category or the small box.
  for (const constraint of ['listings_category_check', 'listings_parcel_size_check'])
    assert.deepEqual(
      told({ code: '23514', message: `new row for relation "listings" violates check constraint "${constraint}"` }),
      [409, 'That category or parcel size is not available yet. Please choose another or try again later.'],
    );
  assert.deepEqual(told({ code: '23514', message: 'Golf bags can no longer be listed.' }), [
    409,
    'Golf bags can no longer be listed.',
  ]);
  // Any other refusal, such as a price out of range, keeps the general message.
  assert.deepEqual(
    told({
      code: '23514',
      message: 'new row for relation "listings" violates check constraint "listings_price_pence_check"',
    }),
    [503, fallback],
  );
  assert.deepEqual(told({ code: '42501', message: 'permission denied' }), [503, fallback]);
});
