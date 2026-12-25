import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { parcelForCategory, sendingAddressInput, tidyPostcode } from '../shared/parcels';
import { listingInput } from '../shared/listings';

// Rule: LIST-08 (docs/rules-register.md)
test('parcel sizes follow the category and are checked', () => {
  assert.equal(parcelForCategory('Drivers'), 'long');
  assert.equal(parcelForCategory('Woods'), 'long');
  assert.equal(parcelForCategory('Putters'), 'club');
  // No longer offered, but listings from before the change still carry it.
  assert.equal(parcelForCategory('Bags & gear'), 'set');
  const base = {
    name: 'G430',
    brand: 'Ping',
    category: 'Drivers',
    condition: 'Good',
    price_pence: 10000,
    location: 'Leeds',
  };
  assert.equal(listingInput.parse(base).parcel_size, null, 'left out, the server fills it from the category');
  assert.equal(listingInput.parse({ ...base, parcel_size: 'set' }).parcel_size, 'set');
  assert.throws(() => listingInput.parse({ ...base, parcel_size: 'huge' }));
});

// Rule: ORD-16 (docs/rules-register.md)
test('sending addresses are tidied and checked', () => {
  assert.equal(tidyPostcode(' ls14ap '), 'LS1 4AP');
  assert.equal(tidyPostcode('sw1a 1aa'), 'SW1A 1AA');
  const saved = sendingAddressInput.parse({
    name: 'Sam Seller',
    line1: '1 Fairway Road',
    city: 'Leeds',
    postcode: 'ls1 4ap',
    phone: '07700 900123',
  });
  assert.deepEqual(saved, {
    name: 'Sam Seller',
    line1: '1 Fairway Road',
    line2: '',
    city: 'Leeds',
    postcode: 'LS1 4AP',
    phone: '07700900123',
  });
  const good = { name: 'Sam Seller', line1: '1 Fairway Road', city: 'Leeds', postcode: 'LS1 4AP' };
  for (const bad of [
    { ...good, postcode: '12345' },
    { ...good, phone: '12' },
    { ...good, name: 'S' },
    { ...good, country: 'FR' },
  ])
    assert.equal(sendingAddressInput.safeParse(bad).success, false, JSON.stringify(bad));
});

// Rules: LIST-08, ORD-16 (docs/rules-register.md)
test('database: parcel sizes and private sending addresses', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    other = '22222222-2222-4222-8222-222222222222';
  const admin = async (sql: string, params: unknown[] = []) => {
    await db.exec('reset role');
    return db.query<any>(sql, params);
  };
  async function as(id: string) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec('set role authenticated');
  }
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    const files = (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort();
    const at = files.findIndex(name => /parcels_and_sending_address/.test(name));
    assert.ok(at > 0);
    const last = files[at];
    for (const file of files.slice(0, at)) await db.exec(await readFile(new URL(file, folder), 'utf8'));
    for (const id of [seller, other]) await db.query("insert into auth.users values($1,'{}',now())", [id]);
    // A listing from before the update gets the usual size for its category.
    await admin(
      "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds'),($1,'Anser','Ping','Putters','Good',8000,'Leeds')",
      [seller],
    );
    await db.exec(await readFile(new URL(last, folder), 'utf8'));
    assert.deepEqual((await admin('select category,parcel_size from public.listings order by category')).rows, [
      { category: 'Drivers', parcel_size: 'long' },
      { category: 'Putters', parcel_size: 'club' },
    ]);

    // The seller can set a size on their own listing; only the three sizes are allowed.
    await as(seller);
    await db.query("update public.listings set parcel_size='set' where category='Putters'");
    await assert.rejects(db.query("update public.listings set parcel_size='huge' where category='Putters'"));

    // A sending address is visible to, and changeable by, its owner only.
    await as(seller);
    await db.query(
      "insert into public.seller_addresses(seller_id,name,line1,city,postcode) values($1,'Sam Seller','1 Fairway Road','Leeds','LS1 4AP')",
      [seller],
    );
    await assert.rejects(
      db.query(
        "insert into public.seller_addresses(seller_id,name,line1,city,postcode) values($1,'Sam','1 Road','Leeds','LS1 4AP')",
        [other],
      ),
      'cannot add an address for someone else',
    );
    await assert.rejects(
      db.query("update public.seller_addresses set postcode='nonsense' where seller_id=$1", [seller]),
    );
    await as(other);
    assert.equal((await db.query('select * from public.seller_addresses')).rows.length, 0, 'hidden from others');
    await db.query("update public.seller_addresses set city='Hacked'");
    await db.query('delete from public.seller_addresses');
    await db.exec('reset role');
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from public.seller_addresses'), 'signed-out visitors have no access');
    assert.deepEqual((await admin('select city from public.seller_addresses')).rows, [{ city: 'Leeds' }]);
  } finally {
    await db.close();
  }
});
