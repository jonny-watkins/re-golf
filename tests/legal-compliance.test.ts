import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Database rules added by the legal review: private-seller declaration, listing reports,
// conversation retention, seller tax details and the HMRC report figures.
test('legal compliance rules', async t => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222',
    other = '33333333-3333-4333-8333-333333333333';
  const admin = async (sql: string, params: unknown[] = []) => {
    await db.exec('reset role');
    return db.query<any>(sql, params);
  };
  async function as(id: string) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec('set role authenticated');
  }
  const call = async (user: string, sql: string, params: unknown[] = []) => {
    await as(user);
    return (await db.query<any>(sql, params)).rows[0];
  };
  const listing = async (owner = seller) =>
    (
      await admin(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [owner],
      )
    ).rows[0].id as string;
  const reserve = async (item: string) => {
    // Earlier test orders would otherwise trip the limit on checkouts started per hour.
    await admin("update public.orders set created_at=now()-interval '2 hours'");
    await as(buyer);
    return (
      await db.query<{ r: any }>('select public.order_action($1,$2,$3,$4,$5) as r', [
        'reserve',
        item,
        randomUUID(),
        null,
        null,
      ])
    ).rows[0].r;
  };

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    for (const id of [seller, buyer, other]) await db.query("insert into auth.users values($1,'{}',now())", [id]);
    await admin('select public.set_checkout_enabled(true)');
    await admin('select public.set_require_payouts(false)');

    // Rule: LIST-09 (docs/rules-register.md)
    await t.test('a seller confirms once that they sell as a private individual', async () => {
      assert.equal(
        (await admin('select private_seller_at from public.profiles where id=$1', [seller])).rows[0].private_seller_at,
        null,
      );
      const first = (await call(seller, 'select public.confirm_private_seller() as at')).at;
      assert.ok(first);
      const again = (await call(seller, 'select public.confirm_private_seller() as at')).at;
      assert.equal(String(again), String(first), 'the first confirmation time is kept');
    });

    // Rule: LIST-10 (docs/rules-register.md)
    await t.test('members can report a listing once; not their own, and only while it is on sale', async () => {
      const item = await listing();
      const made = (await call(buyer, "select public.report_listing($1,'counterfeit','Logo looks fake') as r", [item]))
        .r;
      assert.equal(made.status, 'open');
      await assert.rejects(call(buyer, "select public.report_listing($1,'scam','again')", [item]), /already reported/);
      await assert.rejects(call(seller, "select public.report_listing($1,'other','mine')", [item]), /your own listing/);
      await assert.rejects(call(other, "select public.report_listing($1,'nonsense','x')", [item]), /check/);
      await admin("update public.listings set status='archived' where id=$1", [item]);
      await assert.rejects(call(other, "select public.report_listing($1,'other','gone')", [item]), /no longer on sale/);
      await as(other);
      assert.equal(
        (await db.query('select * from public.listing_reports')).rows.length,
        0,
        'reporters see only their own',
      );
      await as(buyer);
      assert.equal((await db.query('select * from public.listing_reports')).rows.length, 1);
    });

    // Rule: ACC-08 (docs/rules-register.md)
    await t.test('old conversations are deleted unless a report or an order keeps them', async () => {
      const make = async (item: string, ageDays: number) => {
        const conversation = (
          await admin(
            "insert into public.conversations(listing_id,buyer_id,seller_id,listing_title,created_at) values($1,$2,$3,'G430',now()-make_interval(days=>$4)) returning id",
            [item, buyer, seller, ageDays],
          )
        ).rows[0].id as string;
        await admin(
          "insert into public.messages(conversation_id,sender_id,client_id,body,created_at) values($1,$2,gen_random_uuid(),'Still for sale?',now()-make_interval(days=>$3))",
          [conversation, buyer, ageDays],
        );
        return conversation;
      };
      const old = await make(await listing(), 800);
      const recent = await make(await listing(), 10);
      const reported = await make(await listing(), 800);
      await admin(
        "insert into public.conversation_reports(conversation_id,reporter_id,reason,details) values($1,$2,'scam','asked for bank transfer')",
        [reported, buyer],
      );
      await db.exec('reset role; set role service_role');
      const removed = (await db.query<any>("select public.purge_old_conversations(now()-interval '730 days') as n"))
        .rows[0].n;
      assert.equal(removed, 1);
      const left = (await admin('select id from public.conversations')).rows.map((row: any) => row.id);
      assert.ok(!left.includes(old) && left.includes(recent) && left.includes(reported));
      await as(buyer);
      await assert.rejects(db.query('select public.purge_old_conversations(now())'), /permission denied/);
    });

    // Rules: ACC-06, ACC-07 (docs/rules-register.md)
    await t.test('tax details are validated and only the seller sees them', async () => {
      await assert.rejects(
        call(
          seller,
          "select public.save_tax_details('Sam Seller','1990-05-01','1 Fairway Road, Leeds','nino','AB12345')",
        ),
        /not valid/,
      );
      await assert.rejects(
        call(
          seller,
          "select public.save_tax_details('Sam Seller',(now()-interval '10 years')::date,'1 Fairway Road, Leeds','nino','AB123456C')",
        ),
        /18 or over/,
      );
      const saved = (
        await call(
          seller,
          "select public.save_tax_details('Sam Seller','1990-05-01','1 Fairway Road, Leeds','nino','ab 12 34 56 c') as r",
        )
      ).r;
      assert.deepEqual([saved.saved, saved.tax_id_type, saved.tax_id_last4], [true, 'nino', '456C']);
      await as(other);
      assert.equal((await db.query('select * from public.seller_tax_details')).rows.length, 0);
      await admin('delete from public.seller_tax_details');
    });

    // Rule: ACC-06 (docs/rules-register.md)
    await t.test('near the reporting threshold a seller must add tax details before selling again', async () => {
      // 24 earlier paid sales this year: one more is still allowed.
      for (let i = 0; i < 24; i++) {
        const item = await listing();
        await admin(
          "insert into public.orders(listing_id,buyer_id,seller_id,request_id,title,item_pence,fee_pence,delivery_pence,expires_at,status,funds,paid_at,completed_at) values($1,$2,$3,gen_random_uuid(),'G430',1000,300,595,now(),'completed','released',now(),now())",
          [item, buyer, seller],
        );
      }
      assert.equal((await call(seller, 'select public.my_tax_status() as r')).r.needed, false);
      const order = await reserve(await listing());
      await admin(
        "update public.orders set status='completed', funds='released', paid_at=now(), completed_at=now() where id=$1",
        [order.id],
      );
      assert.equal((await call(seller, 'select public.my_tax_status() as r')).r.needed, true);
      await assert.rejects(reserve(await listing()), /needs to add their tax details/);
      await call(
        seller,
        "select public.save_tax_details('Sam Seller','1990-05-01','1 Fairway Road, Leeds','utr','1234567890')",
      );
      assert.equal((await reserve(await listing())).status, 'awaiting_payment');
    });

    await t.test('the yearly report adds up each seller by quarter', async () => {
      await db.exec('reset role; set role service_role');
      const year = new Date().getFullYear();
      const row = (await db.query<any>('select * from public.platform_report($1)', [year])).rows.find(
        (r: any) => r.seller_id === seller,
      );
      assert.equal(row.sales, 25);
      // 24 sales of £10 plus £5.95 delivery, and one £100 sale plus delivery; the buyer fee is not the seller's.
      const delivery = Number(
        (await db.query<any>("select delivery_pence from public.orders where item_pence=10000 and status='completed'"))
          .rows[0].delivery_pence,
      );
      assert.equal(Number(row.pence), 24 * 1595 + 10000 + delivery);
      assert.equal(row.tax_id_type, 'utr');
      const quarters = [1, 2, 3, 4].reduce((sum, q) => sum + row[`q${q}_sales`], 0);
      assert.equal(quarters, 25);
      await as(seller);
      await assert.rejects(db.query('select * from public.platform_report(2026)'), /permission denied/);
    });
  } finally {
    await db.close();
  }
});
