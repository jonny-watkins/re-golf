import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Rule: PAY-09 (docs/rules-register.md)
test("database: a card dispute ends by the bank's decision, and nothing is paid or refunded before it", async () => {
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
  const system = (action: string, order: string, ref: string | null = null, event: string | null = null) =>
    server('select public.order_system($1,$2,$3,$4) as r', [action, order, ref, event]);
  const clawback = (action: string, order: string, ref: string, refund = false) =>
    server('select public.order_clawback($1,$2,$3,$4) as r', [action, order, ref, refund]);
  const dispute = (action: string, order: string, ref: string | null = 'dp_1', event: string | null = null) =>
    server('select public.order_dispute($1,$2,$3,$4) as r', [action, order, ref, event]);
  /** An order that has been paid for and posted. */
  async function posted() {
    await db.exec("reset role; update public.orders set created_at=now()-interval '2 hours'");
    const listing = (
      await db.query<{ id: string }>(
        "insert into public.listings(seller_id,name,brand,category,condition,price_pence,location) values($1,'G430','Ping','Drivers','Good',10000,'Leeds') returning id",
        [seller],
      )
    ).rows[0].id;
    const order = await member(buyer, 'reserve', { listing });
    await system('payment_succeeded', order.id, 'pi_' + order.id);
    await member(seller, 'dispatch', { order: order.id, text: 'Royal Mail RM123456789GB' });
    return order.id as string;
  }
  /** An order whose seller has been paid. */
  async function paidOut() {
    const order = await posted();
    await member(buyer, 'confirm_delivery', { order });
    await member(buyer, 'accept', { order });
    await system('released', order, 'tr_1');
    return order;
  }
  /** What the webhook does when the bank opens a dispute. */
  async function opened(order: string) {
    await system('chargeback', order, 'dp_1', 'evt_' + randomUUID());
    await clawback('start', order, 'dp_1');
  }
  const read = async (order: string) => {
    await db.exec('reset role');
    return (
      await db.query<Record<string, any>>(
        'select status,funds,dispute_outcome,refund_ref,reversal_ref from public.orders where id=$1',
        [order],
      )
    ).rows[0];
  };
  const state = async (order: string) => {
    const row = await read(order);
    return [row.status, row.funds, row.dispute_outcome].join(' ');
  };
  const emails = async (template: string) => {
    await db.exec('reset role');
    return (await db.query('select 1 from public.email_outbox where template=$1 and user_id=$2', [template, seller]))
      .rows.length;
  };
  const undecided = /bank has not decided/;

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

    // 1. An order with no card dispute has no dispute to end.
    let order = await posted();
    assert.equal((await read(order)).dispute_outcome, null);
    await assert.rejects(dispute('lost', order), /no card dispute/);

    // 2. Disputed before the seller was paid. While the bank decides, support can neither pay nor refund.
    await opened(order);
    assert.equal(await state(order), 'disputed held open');
    await assert.rejects(system('resolve_release', order, 'support'), undecided);
    await assert.rejects(system('resolve_refund', order, 'support'), undecided);
    assert.equal(await state(order), 'disputed held open');
    // The bank finds for the buyer and keeps the money: the order closes with no payment from Relofted.
    await dispute('lost', order, 'dp_1', 'evt_lost');
    assert.equal(await state(order), 'cancelled refunded lost');
    assert.equal((await read(order)).refund_ref, 'dp_1');
    assert.equal(await emails('dispute_lost'), 1, 'the seller is told');
    // The same message from the payment provider, sent twice, changes nothing.
    await dispute('lost', order, 'dp_1', 'evt_lost');
    await dispute('lost', order, 'dp_1', 'evt_lost_again');
    assert.equal(await emails('dispute_lost'), 1);
    await assert.rejects(system('resolve_release', order, 'support'), /not in dispute/);

    // 3. Disputed before payout, and the bank finds for Relofted: support decides, as for any problem.
    order = await posted();
    await opened(order);
    await dispute('won', order);
    assert.equal(await state(order), 'disputed held won');
    await system('resolve_release', order, 'support');
    assert.equal(await state(order), 'completed release_due won');

    // 4. Disputed after the seller was paid: the payout is taken back and waits for the bank.
    order = await paidOut();
    await opened(order);
    assert.equal(await state(order), 'disputed reversal_due open');
    await clawback('reversed', order, 'trr_1');
    assert.equal(await state(order), 'disputed reversed open');
    await assert.rejects(dispute('release', order), undecided);
    await dispute('won', order);
    // Won: support pays the seller again...
    await dispute('release', order, 'support');
    assert.equal(await state(order), 'completed release_due won');
    await system('released', order, 'tr_2');
    assert.equal(await state(order), 'completed released won');

    // 5. ...or refunds the buyer instead.
    order = await paidOut();
    await opened(order);
    await clawback('reversed', order, 'trr_2');
    await dispute('won', order);
    await dispute('refund', order, 'support');
    assert.equal(await state(order), 'cancelled refund_due won');

    // 6. Lost after the seller was paid and the payout taken back: closed.
    order = await paidOut();
    await opened(order);
    await clawback('reversed', order, 'trr_3');
    await dispute('lost', order);
    assert.equal(await state(order), 'cancelled refunded lost');
    await assert.rejects(dispute('release', order), /not waiting for a decision/);

    // 7. Lost while the payout is still being taken back: it closes when the payout is back.
    order = await paidOut();
    await opened(order);
    await dispute('lost', order);
    assert.equal(await state(order), 'disputed reversal_due lost');
    await clawback('reversed', order, 'trr_4');
    assert.equal(await state(order), 'cancelled refunded lost');

    // 8. An order from before rule PAY-10, on which support had started a refund after payout, then the
    //    bank opened a dispute: the buyer is not refunded by Relofted as well while the bank holds the money.
    order = await paidOut();
    await clawback('start', order, 'dp_1');
    await db.exec('reset role');
    await db.query('update public.orders set refund_after_reversal = true where id = $1', [order]);
    await system('chargeback', order, 'dp_1', 'evt_' + randomUUID());
    await clawback('reversed', order, 'trr_5');
    assert.equal(await state(order), 'disputed reversed open');

    // 9. Without a dispute, a refund after payout that support started before rule PAY-10 still goes through.
    order = await paidOut();
    await clawback('start', order, 'dp_1');
    await db.exec('reset role');
    await db.query('update public.orders set refund_after_reversal = true where id = $1', [order]);
    await clawback('reversed', order, 'trr_6');
    assert.equal(await state(order), 'cancelled refund_due ');

    // 10. The dispute was recorded but the payout was not stopped (the second step failed): the seller
    //     still cannot be paid while the bank decides (rule PAY-08). Once the bank finds for Relofted, they can.
    order = await posted();
    await member(buyer, 'confirm_delivery', { order });
    await member(buyer, 'accept', { order });
    await system('chargeback', order, 'dp_1', 'evt_' + randomUUID());
    assert.equal(await state(order), 'completed release_due open');
    const claim = (id: string) => server<boolean>('select public.order_claim_release($1) as r', [id]);
    assert.equal(await claim(order), false);
    await dispute('won', order);
    assert.equal(await claim(order), true);

    // 11. Members cannot end a dispute themselves.
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer]);
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select public.order_dispute($1,$2)', ['won', order]), /permission denied/);
  } finally {
    await db.close();
  }
});
