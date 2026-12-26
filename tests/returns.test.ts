import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { labelType } from '../server/orders';

// Rule: ORD-11 (docs/rules-register.md)
test('return labels are recognised by their contents, not their name', () => {
  assert.equal(labelType(Buffer.from('%PDF-1.7\n...')), 'application/pdf');
  assert.equal(labelType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(labelType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  for (const other of ['<html><script>', 'GIF89a', '%PD', '']) assert.equal(labelType(Buffer.from(other)), null, other);
});

test('a reported problem is settled by refund, tracked return, withdrawal or support', async t => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222',
    other = '33333333-3333-4333-8333-333333333333';
  const address = 'Sam Seller, 1 Fairway Road, Leeds, LS1 1AA';
  const tracking = 'Royal Mail RM123456789GB';
  const admin = async (sql: string, params: unknown[] = []) => {
    await db.exec('reset role');
    return db.query<any>(sql, params);
  };
  async function as(id: string) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec('set role authenticated');
  }
  const act = async (user: string, action: string, args: { listing?: string; order?: string; text?: string } = {}) => {
    await as(user);
    return (
      await db.query<{ r: any }>('select public.order_action($1,$2,$3,$4,$5) as r', [
        action,
        args.listing ?? null,
        action === 'reserve' ? randomUUID() : null,
        args.order ?? null,
        args.text ?? null,
      ])
    ).rows[0].r;
  };
  const settle = async (user: string, action: string, order: string, text: string | null = null) => {
    await as(user);
    return (await db.query<{ r: any }>('select public.order_return($1,$2,$3) as r', [action, order, text])).rows[0].r;
  };
  const system = async (action: string, order: string, ref: string | null = null) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: any }>('select public.order_system($1,$2,$3,null) as r', [action, order, ref])).rows[0]
      .r;
  };
  const sweep = async () => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: Record<string, number> }>('select public.order_sweep() as r')).rows[0].r;
  };
  const fetchOrder = async (id: string) => (await admin('select * from public.orders where id=$1', [id])).rows[0];
  const listingStatus = async (order: string) =>
    (
      await admin('select l.status from public.listings l join public.orders o on o.listing_id=l.id where o.id=$1', [
        order,
      ])
    ).rows[0].status;
  const emails = async (order: string) =>
    (
      await admin("select user_id, template from public.email_outbox where data->>'order_id'=$1 order by id", [order])
    ).rows
      .map((row: any) => `${row.user_id === buyer ? 'buyer' : 'seller'}:${row.template}`)
      .slice(4); // after paid, sold, posted and the problem report
  /** A posted order on which the buyer has reported a problem. */
  async function disputed() {
    await admin("update public.orders set created_at=now()-interval '2 hours'");
    await as(seller);
    // A member lists with both confirmations given, as the database now requires (LIST-09, LIST-11).
    await db.query('select public.confirm_private_seller()');
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location,genuine_confirmed_at) values($1,'G430','Ping','Drivers','Good',10000,'Leeds',now()) returning id",
        [seller],
      )
    ).rows[0].id;
    const order = await act(buyer, 'reserve', { listing });
    await system('payment_succeeded', order.id, 'pi_' + order.id);
    await act(seller, 'dispatch', { order: order.id, text: tracking });
    return (await act(buyer, 'report_issue', { order: order.id, text: 'Shaft is cracked' })).id as string;
  }

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    // Photos need Supabase Storage, which the in-memory database does not have.
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    for (const id of [seller, buyer, other]) await db.query("insert into auth.users values($1,'{}',now())", [id]);
    await admin('select public.set_checkout_enabled(true)');
    // The payout rule has its own test; here sellers do not need a payout account.
    await admin('select public.set_require_payouts(false)');

    // Rule: ORD-09 (docs/rules-register.md)
    await t.test('the seller can refund straight away without asking for the item back', async () => {
      const order = await disputed();
      await assert.rejects(settle(buyer, 'refund', order), /Seller action only/);
      await assert.rejects(settle(other, 'refund', order), /Order unavailable/);
      const after = await settle(seller, 'refund', order);
      assert.deepEqual([after.status, after.funds], ['cancelled', 'refund_due']);
      assert.equal(await listingStatus(order), 'archived');
      assert.deepEqual(await emails(order), ['buyer:order_refunding', 'seller:order_cancelled']);
      await assert.rejects(settle(seller, 'refund', order), /no open problem/);
    });

    // Rules: ORD-09, ORD-10 (docs/rules-register.md)
    await t.test('a tracked return: address, deadline, tracking, then refund when the seller has it back', async () => {
      const order = await disputed();
      await assert.rejects(settle(buyer, 'return_posted', order, tracking), /has not asked for the item back/);
      await assert.rejects(settle(buyer, 'request_return', order, address), /Seller action only/);
      await assert.rejects(settle(seller, 'request_return', order, 'Leeds'), /Enter the address/);
      let after = await settle(seller, 'request_return', order, address);
      assert.equal(after.return_address, address);
      const days = (Date.parse(after.return_by) - Date.now()) / 86_400_000;
      assert.ok(days > 4.9 && days < 5.1, 'the buyer has five days to post it back');
      // Repeating the request changes nothing.
      assert.equal((await settle(seller, 'request_return', order, 'Somewhere else entirely')).return_address, address);
      await assert.rejects(settle(buyer, 'return_posted', order, 'RM1'), /carrier and tracking/);
      await assert.rejects(settle(seller, 'return_posted', order, tracking), /Buyer action only/);
      after = await settle(buyer, 'return_posted', order, tracking);
      assert.equal(after.return_tracking, tracking);
      assert.deepEqual([after.status, after.funds], ['disputed', 'held']);
      await assert.rejects(settle(buyer, 'withdraw', order), /already posted the item back/);
      after = await settle(seller, 'refund', order);
      assert.deepEqual([after.status, after.funds, after.return_address], ['cancelled', 'refund_due', null]);
      assert.deepEqual(await emails(order), [
        'buyer:return_requested',
        'seller:return_posted',
        'buyer:order_refunding',
        'seller:order_cancelled',
      ]);
      // The seller's address is not kept in the order history.
      const notes = (await admin('select note from public.order_events where order_id=$1', [order])).rows;
      assert.ok(!notes.some((row: any) => String(row.note).includes('Fairway')));
    });

    // Rule: ORD-10 (docs/rules-register.md)
    await t.test('the seller is paid if the buyer does not post the item back in time', async () => {
      const order = await disputed();
      await settle(seller, 'request_return', order, address);
      assert.equal((await sweep()).return_not_posted, 0);
      await admin("update public.orders set return_by=now()-interval '1 minute' where id=$1", [order]);
      assert.equal((await sweep()).return_not_posted, 1);
      const after = await fetchOrder(order);
      assert.deepEqual([after.status, after.funds, after.return_address], ['completed', 'release_due', null]);
      assert.deepEqual(await emails(order), [
        'buyer:return_requested',
        'buyer:return_expired',
        'seller:order_completed',
      ]);
    });

    // Rule: ORD-10 (docs/rules-register.md)
    await t.test('the buyer is refunded automatically if the seller never confirms the return', async () => {
      const order = await disputed();
      await settle(seller, 'request_return', order, address);
      await settle(buyer, 'return_posted', order, tracking);
      // Posting it back before the deadline stops the "not posted" rule, even once the deadline passes.
      await admin("update public.orders set return_by=now()-interval '1 minute' where id=$1", [order]);
      assert.deepEqual([(await sweep()).return_not_posted, (await fetchOrder(order)).status], [0, 'disputed']);
      await admin("update public.orders set return_posted_at=now()-interval '11 days' where id=$1", [order]);
      assert.equal((await sweep()).return_assumed, 1);
      const after = await fetchOrder(order);
      assert.deepEqual([after.status, after.funds], ['cancelled', 'refund_due']);
      assert.equal(await listingStatus(order), 'archived');
    });

    // Rule: ORD-09 (docs/rules-register.md)
    await t.test('asking support to decide stops the automatic deadlines', async () => {
      const order = await disputed();
      await settle(seller, 'request_return', order, address);
      await settle(buyer, 'return_posted', order, tracking);
      await assert.rejects(settle(seller, 'escalate', order), /Say what you need/);
      const after = await settle(seller, 'escalate', order, 'A different club came back');
      assert.ok(after.return_escalated_at);
      await admin(
        "update public.orders set return_by=now()-interval '20 days', return_posted_at=now()-interval '11 days' where id=$1",
        [order],
      );
      const swept = await sweep();
      assert.deepEqual([swept.return_not_posted, swept.return_assumed], [0, 0]);
      assert.equal((await fetchOrder(order)).status, 'disputed');
      // Support's existing decision still applies, and clears the address.
      const decided = await system('resolve_release', order, 'support');
      assert.deepEqual([decided.status, decided.funds, decided.return_address], ['completed', 'release_due', null]);
      // Once support is deciding, a return can no longer be started.
      const second = await disputed();
      await settle(buyer, 'escalate', second, 'Seller is not replying');
      await assert.rejects(settle(seller, 'request_return', second, address), /support is deciding/);
    });

    // Rule: ORD-09 (docs/rules-register.md)
    await t.test('the buyer can withdraw the problem, which pays the seller', async () => {
      const order = await disputed();
      await assert.rejects(settle(seller, 'withdraw', order), /Buyer action only/);
      const after = await settle(buyer, 'withdraw', order);
      assert.deepEqual([after.status, after.funds], ['completed', 'release_due']);
      assert.deepEqual(await emails(order), ['seller:order_completed']);
    });

    // Rules: FEE-06, ORD-09 (docs/rules-register.md)
    await t.test('a partial refund: the buyer keeps the item and gets part of the price and fee back', async () => {
      const order = await disputed();
      await assert.rejects(settle(buyer, 'offer_partial', order, '2000'), /Seller action only/);
      await assert.rejects(settle(buyer, 'accept_partial', order), /no partial refund offer/);
      for (const bad of ['0', '10000', '12000', '-5', '20.50', 'lots', null])
        await assert.rejects(settle(seller, 'offer_partial', order, bad), /below the item price/, String(bad));
      let after = await settle(seller, 'offer_partial', order, '3000');
      assert.deepEqual([after.status, after.funds, after.partial_offer_pence], ['disputed', 'held', 3000]);
      // The buyer declines; the problem stays open and the seller can offer again.
      after = await settle(buyer, 'decline_partial', order);
      assert.deepEqual([after.status, after.partial_offer_pence], ['disputed', null]);
      await settle(seller, 'offer_partial', order, '2000');
      await assert.rejects(settle(seller, 'accept_partial', order), /Buyer action only/);
      // The buyer accepts the amount they were shown. If the seller has changed the offer since, it is refused.
      await assert.rejects(settle(buyer, 'accept_partial', order, '3000'), /seller has changed the offer/);
      after = await settle(buyer, 'accept_partial', order, '2000');
      // £20 of the £100 item, plus the same fifth of the buyer protection fee (£5.70 → £1.14).
      assert.deepEqual(
        [after.status, after.funds, after.partial_item_pence, after.partial_refund_pence, after.partial_offer_pence],
        ['completed', 'release_due', 2000, 2000 + Math.round(after.fee_pence / 5), null],
      );
      assert.equal(await listingStatus(order), 'sold');
      assert.deepEqual(await emails(order), [
        'buyer:partial_offered',
        'seller:partial_declined',
        'buyer:partial_offered',
        'buyer:partial_accepted_buyer',
        'seller:partial_accepted_seller',
      ]);
      // The seller's emailed amount is what they will receive: item and delivery, less the £20.
      const sellerEmail = (
        await admin(
          "select data from public.email_outbox where data->>'order_id'=$1 and template='partial_accepted_seller'",
          [order],
        )
      ).rows[0].data;
      assert.equal(sellerEmail.seller_pence, after.item_pence + after.delivery_pence - 2000);
      // The worker records the refund it made; repeating it changes nothing.
      await db.exec('reset role; set role service_role');
      await db.query("select public.order_partial_refunded($1,'re_partial')", [order]);
      await db.query("select public.order_partial_refunded($1,'re_other')", [order]);
      assert.equal((await fetchOrder(order)).partial_refund_ref, 're_partial');
      assert.equal((await emails(order)).at(-1), 'buyer:partial_refunded');
    });

    await t.test('a partial refund cannot be offered once a return or support decision is under way', async () => {
      const order = await disputed();
      await settle(seller, 'offer_partial', order, '1500');
      // Asking for the item back replaces the offer.
      const after = await settle(seller, 'request_return', order, address);
      assert.equal(after.partial_offer_pence, null);
      await assert.rejects(settle(seller, 'offer_partial', order, '1500'), /asked for the item back/);
      await assert.rejects(settle(buyer, 'accept_partial', order), /no partial refund offer/);
      const second = await disputed();
      await settle(seller, 'offer_partial', second, '1500');
      assert.equal((await settle(buyer, 'escalate', second, 'Not enough')).partial_offer_pence, null);
      await assert.rejects(settle(seller, 'offer_partial', second, '1500'), /support is deciding/);
      // A pending offer goes when the problem is settled another way.
      const third = await disputed();
      await settle(seller, 'offer_partial', third, '1500');
      assert.equal((await settle(buyer, 'withdraw', third)).partial_offer_pence, null);
    });

    // Rule: ORD-11 (docs/rules-register.md)
    await t.test('the seller can pay for the return with a prepaid label, removed once settled', async () => {
      const order = await disputed();
      const label = async (user: string, id = order) => {
        await db.exec('reset role; set role service_role');
        return (
          await db.query<{ r: any }>("select public.attach_return_label($1,$2,'application/pdf',$3) as r", [
            id,
            user,
            new TextEncoder().encode('%PDF-1.4 label'),
          ])
        ).rows[0].r;
      };
      await assert.rejects(label(seller), /Ask for the item back first/);
      await settle(seller, 'request_return', order, address);
      await assert.rejects(label(buyer), /Order unavailable/);
      assert.ok((await label(seller)).return_label_at);
      await label(seller); // a corrected label replaces the first, without a second email
      assert.equal((await admin('select count(*)::int as n from public.order_return_labels')).rows[0].n, 1);
      assert.deepEqual(await emails(order), ['buyer:return_requested', 'buyer:return_label']);
      // Members cannot read labels directly; the server serves them to the buyer and seller.
      await as(buyer);
      await assert.rejects(db.query('select * from public.order_return_labels'), /permission denied/);
      await assert.rejects(
        db.query("select public.attach_return_label($1,$2,'application/pdf','\\x00')", [order, seller]),
        /permission denied/,
      );
      await settle(buyer, 'return_posted', order, tracking);
      await assert.rejects(label(seller), /already posted/);
      await settle(seller, 'refund', order);
      assert.equal((await admin('select count(*)::int as n from public.order_return_labels')).rows[0].n, 0);
      assert.ok((await fetchOrder(order)).return_label_at, 'the order still records that the seller paid');
    });

    await t.test('a card dispute is for support only, and only open problems can be settled', async () => {
      const order = await disputed();
      await settle(seller, 'request_return', order, address);
      await system('chargeback', order, 'dp_1');
      await assert.rejects(settle(seller, 'refund', order), /support is handling/);
      await assert.rejects(settle(buyer, 'withdraw', order), /support is handling/);
      await admin("update public.orders set return_by=now()-interval '1 minute' where id=$1", [order]);
      assert.equal((await sweep()).return_not_posted, 0);
      // An order with no problem reported.
      const paid = await disputed();
      await settle(buyer, 'withdraw', paid);
      await assert.rejects(settle(seller, 'refund', paid), /no open problem/);
      await db.exec('reset role; set role anon');
      await assert.rejects(db.query("select public.order_return('refund',$1)", [order]), /permission denied/);
    });
  } finally {
    await db.close();
  }
});
