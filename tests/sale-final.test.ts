import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { disputeRefusal } from '../server/card-dispute';

// Rule: PAY-10 (docs/rules-register.md)
test('database: once the seller has been paid, support cannot take the payout back to refund the buyer', async () => {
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
    await member(buyer, 'accept', { order: order.id });
    return order.id as string;
  }
  const state = async (order: string) => {
    await db.exec('reset role');
    const row = (
      await db.query<{ status: string; funds: string }>('select status, funds from public.orders where id=$1', [order])
    ).rows[0];
    return `${row.status} ${row.funds}`;
  };
  const clawback = (order: string, ref: string, refund: boolean) =>
    server('select public.order_clawback($1,$2,$3,$4) as r', ['start', order, ref, refund]);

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

    // 1. Paid: a support refund is refused, in words support can be shown, and nothing changes.
    let order = await due();
    await server('select public.order_system($1,$2,$3,null) as r', ['released', order, 'tr_1']);
    const refusal = await clawback(order, 'support', true).then(
      () => null,
      error => error as { code?: string; message?: string },
    );
    assert.match(refusal?.message || '', /^The seller has been paid for this order, so the sale is final/);
    assert.equal(refusal?.code, '23514');
    assert.equal(disputeRefusal(refusal), refusal?.message, 'the server passes these words on to support');
    assert.equal(await state(order), 'completed released');

    // 2. Paid, and the buyer's bank disputes the charge: that is not Relofted's choice, and the payout
    //    is still taken back (rule PAY-07).
    await clawback(order, 'dp_1', false);
    assert.equal(await state(order), 'disputed reversal_due');

    // 3. Not paid yet: support can still stop the payout.
    order = await due();
    await clawback(order, 'support', true);
    assert.equal(await state(order), 'disputed held');
  } finally {
    await db.close();
  }
});
