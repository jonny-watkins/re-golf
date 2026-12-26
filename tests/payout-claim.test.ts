import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { definitelyNotPaid } from '../server/payout-claim';

// Rule: PAY-08 (docs/rules-register.md)
test('database: an order being paid to its seller cannot be refunded or frozen until the payout is settled', async () => {
  const db = new PGlite();
  const seller = '11111111-1111-4111-8111-111111111111',
    buyer = '22222222-2222-4222-8222-222222222222';
  const server = async <T = any>(sql: string, params: unknown[] = []) => {
    await db.exec('reset role; set role service_role');
    return (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T;
  };
  const member = async (id: string, action: string, args: { listing?: string; order?: string; text?: string }) => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec('set role authenticated');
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
  /** An order the buyer has accepted: the seller is due to be paid. */
  async function due() {
    await db.exec("reset role; update public.orders set created_at=now()-interval '2 hours'");
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [seller],
      )
    ).rows[0].id;
    const order = await member(buyer, 'reserve', { listing });
    await server('select public.order_system($1,$2,$3,null) as r', ['payment_succeeded', order.id, 'pi_' + order.id]);
    await member(seller, 'dispatch', { order: order.id, text: 'Royal Mail RM123456789GB' });
    await member(buyer, 'confirm_delivery', { order: order.id });
    const accepted = await member(buyer, 'accept', { order: order.id });
    assert.equal(accepted.funds, 'release_due');
    return order.id as string;
  }
  const claim = (order: string) => server<boolean>('select public.order_claim_release($1) as r', [order]);
  const funds = async (order: string) => {
    await db.exec('reset role');
    return (await db.query<{ funds: string }>('select funds from public.orders where id=$1', [order])).rows[0].funds;
  };
  const stop = (order: string) =>
    server('select public.order_clawback($1,$2,$3,$4) as r', ['start', order, 'support', true]);
  const refused = /being paid to the seller/;

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,raw_user_meta_data jsonb,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;`);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(folder)).filter(name => !/listing_photos|harden_function/.test(name)).sort())
      await db.exec(await readFile(new URL(file, folder), 'utf8'));
    for (const id of [seller, buyer]) await db.query("insert into auth.users values($1,'{}',now())", [id]);
    await db.exec('select public.set_checkout_enabled(true); select public.set_require_payouts(false)');

    // 1. Claimed, then paid: nothing can pull the order away in between.
    let order = await due();
    assert.equal(await claim(order), true);
    assert.equal(await claim(order), false, 'a second payout run cannot claim the same order');
    await assert.rejects(stop(order), refused, 'support cannot stop the payout while it is being made');
    assert.equal(await funds(order), 'release_due');
    await server('select public.order_system($1,$2,$3,null) as r', ['released', order, 'tr_1']);
    assert.equal(await funds(order), 'released');
    // Once paid, the sale is final (rule PAY-10): support cannot take the payout back.
    await assert.rejects(stop(order), /sale is final/);
    assert.equal(await funds(order), 'released');

    // 2. Claimed, but the payment provider refused outright: the claim is given up and support can act.
    order = await due();
    assert.equal(await claim(order), true);
    await server('select public.order_unclaim_release($1) as r', [order]);
    await stop(order);
    assert.equal(await funds(order), 'held');
    assert.equal(await claim(order), false, 'an order that is no longer due cannot be claimed');

    // 3. A run that died mid-payment: its claim can be taken over after ten minutes, never sooner.
    order = await due();
    assert.equal(await claim(order), true);
    await db.exec("reset role; update private.order_release_claims set claimed_at = now() - interval '9 minutes'");
    assert.equal(await claim(order), false);
    await db.exec("reset role; update private.order_release_claims set claimed_at = now() - interval '11 minutes'");
    await assert.rejects(stop(order), refused, 'an old claim still protects the order');
    assert.equal(await claim(order), true);

    // 4. Not claimed: support can stop a payout that has not started, as before.
    order = await due();
    await stop(order);
    assert.equal(await funds(order), 'held');

    // Members cannot make or see claims.
    await db.exec('reset role; set role authenticated');
    await assert.rejects(db.query('select public.order_claim_release($1)', [order]), /permission denied/);
    await assert.rejects(db.query('select * from private.order_release_claims'), /permission denied/);
  } finally {
    await db.close();
  }
});

// Rule: PAY-08 (docs/rules-register.md)
test('a claim is given up only when the payment provider certainly did not pay', () => {
  const stripe = (type: string) => Object.assign(new Error('x'), { type });
  // The request was refused, or never sent: no money moved.
  for (const type of ['StripeInvalidRequestError', 'StripePermissionError', 'StripeAuthenticationError'])
    assert.equal(definitelyNotPaid(stripe(type)), true, type);
  assert.equal(definitelyNotPaid(new Error('Order has no payment to release')), true);
  assert.equal(definitelyNotPaid(new Error('Payment has no charge to release from')), true);
  // The answer was lost or unclear: the money may have moved, so the claim stays and the payout is tried again.
  for (const type of ['StripeConnectionError', 'StripeAPIError', 'StripeRateLimitError', 'StripeIdempotencyError'])
    assert.equal(definitelyNotPaid(stripe(type)), false, type);
  assert.equal(definitelyNotPaid(new Error('socket hang up')), false);
  assert.equal(definitelyNotPaid('provider unavailable'), false);
});
