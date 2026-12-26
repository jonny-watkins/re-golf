// Compares what Stripe says happened to money with what the orders table says, and checks that
// nothing is stuck: refunds and payouts that are due, order deadlines, and queued emails. Read-only.
// Exits with code 1 if anything is wrong, so it can be scheduled as an alert
// (.github/workflows/money-check.yml runs it and GitHub emails the repository owner on failure).
//   npm run orders:reconcile            (last 30 days)
//   npm run orders:reconcile -- 90      (last 90 days)
// Settings come from .env when there is one, otherwise from the environment (a scheduled run).
import dotenv from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { missing } from '../server/db.js';
import { expectedMoney, overdue } from '../server/reconcile-expect.js';

const config = readConfig(existsSync('.env') ? (dotenv.parse(readFileSync('.env')) as NodeJS.ProcessEnv) : process.env);
if (!config.stripeSecretKey) throw new Error('Set the Stripe keys in .env first.');
const days = Number(process.argv[2] || 30);
const since = new Date(Date.now() - days * 86_400_000);
const stripe = new Stripe(config.stripeSecretKey);
const admin = createClient(config.supabaseUrl, config.secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const money = (pence: number) => '£' + (pence / 100).toFixed(2);
type Order = {
  id: string;
  title: string;
  status: string;
  funds: string;
  total_pence: number;
  item_pence: number;
  delivery_pence: number;
  payment_ref: string | null;
  seller_id: string;
  updated_at: string;
  partial_item_pence?: number | null;
  partial_refund_pence?: number | null;
  dispute_outcome?: string | null;
  refund_ref?: string | null;
};

const columns = 'id,title,status,funds,total_pence,item_pence,delivery_pence,payment_ref,seller_id,updated_at';
// Orders made in the period, and any older order whose money is still due to move or which is frozen:
// an old order that is stuck must not drop out of sight.
const read = (select: string) =>
  admin
    .from('orders')
    .select(select)
    .or(`created_at.gte."${since.toISOString()}",funds.in.(release_due,refund_due,reversal_due),status.eq.disputed`)
    .order('created_at');
// An accepted partial refund changes what Stripe should show. Its columns arrive with a later migration.
const partial = ',partial_item_pence,partial_refund_pence';
// So does the bank's decision on a card dispute; its column arrives later still.
// And so does a postage label bought by Relofted: the seller is then not paid the postage.
let found = await read(columns + partial + ',dispute_outcome,refund_ref,label_parcel');
if (found.error && missing(found.error)) found = await read(columns + partial + ',dispute_outcome,refund_ref');
if (found.error && missing(found.error)) found = await read(columns + partial);
if (found.error && missing(found.error)) found = await read(columns);
const { data, error } = found;
if (error) throw new Error('Orders could not be read: ' + error.code);
const orders = data as unknown as Order[];
const problems: string[] = [],
  pending: string[] = [];
const totals = { charged: 0, refunded: 0, paidToSellers: 0, held: 0 };
// Sellers who can be paid: money due to them should move within minutes.
const payable = new Set(
  ((await admin.from('seller_accounts').select('seller_id').eq('payouts_enabled', true)).data || []).map(
    row => row.seller_id as string,
  ),
);

for (const order of orders) {
  const label = `${order.id.slice(0, 8)} "${order.title}" (${order.status}, ${order.funds})`;
  if (!order.payment_ref) {
    if (order.funds !== 'none') problems.push(`${label}: money state without a Stripe payment`);
    continue;
  }
  const intent = await stripe.paymentIntents.retrieve(order.payment_ref, { expand: ['latest_charge'] });
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const refunded = charge?.amount_refunded ?? 0;
  let transferred = 0;
  for await (const transfer of stripe.transfers.list({ transfer_group: order.id, limit: 100 }))
    transferred += transfer.amount - transfer.amount_reversed;
  if (intent.status !== 'succeeded' || intent.amount_received !== order.total_pence)
    problems.push(
      `${label}: Stripe charged ${money(intent.amount_received)} (${intent.status}), order total is ${money(order.total_pence)}`,
    );
  // A dispute the bank decided for Relofted is over: the order carries on as any other.
  if (
    charge?.disputed &&
    order.status !== 'disputed' &&
    order.dispute_outcome !== 'won' &&
    !['refunded', 'reversed'].includes(order.funds)
  )
    problems.push(`${label}: Stripe shows a card dispute but the order is not frozen`);
  const expect = (wantRefund: number, wantTransfer: number) => {
    if (refunded !== wantRefund)
      problems.push(`${label}: Stripe refunded ${money(refunded)}, expected ${money(wantRefund)}`);
    if (transferred !== wantTransfer)
      problems.push(`${label}: Stripe paid the seller ${money(transferred)}, expected ${money(wantTransfer)}`);
  };
  const waitingMinutes = (Date.now() - Date.parse(order.updated_at)) / 60_000;
  switch (order.funds) {
    case 'held':
    case 'released':
    case 'refunded':
    case 'reversed': {
      const want = expectedMoney(order)!;
      expect(want.refunded, want.transferred);
      if (overdue(order, true, waitingMinutes))
        problems.push(
          `${label}: a card dispute has been open for ${Math.round(waitingMinutes / 1440)} days. Check it in the Stripe dashboard`,
        );
      if (order.funds === 'held') totals.held += order.total_pence;
      break;
    }
    case 'release_due':
    case 'refund_due':
    case 'reversal_due':
      // In progress. A seller who has not set up payouts can legitimately wait; everything else should not.
      if (overdue(order, payable.has(order.seller_id), waitingMinutes))
        problems.push(`${label}: waiting ${Math.round(waitingMinutes)} minutes for the money to move`);
      else
        pending.push(
          order.dispute_outcome === 'open'
            ? `${label}: waiting for the buyer's bank to decide a card dispute`
            : `${label}: in progress for ${Math.round(waitingMinutes)} minutes`,
        );
      break;
    default:
      problems.push(`${label}: Stripe has a payment but the order shows no money`);
  }
  totals.charged += intent.amount_received;
  totals.refunded += refunded;
  totals.paidToSellers += transferred;
}

// The other direction: money Stripe holds that no order accounts for.
const known = new Set(orders.map(order => order.payment_ref));
let orphans = 0;
for await (const intent of stripe.paymentIntents.list({
  created: { gte: Math.floor(since.getTime() / 1000) },
  limit: 100,
  expand: ['data.latest_charge'],
})) {
  if (intent.status !== 'succeeded' || known.has(intent.id)) continue;
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  if ((charge?.amount_refunded ?? 0) >= intent.amount_received) continue; // fully returned, nothing owed
  orphans++;
  problems.push(
    `Stripe payment ${intent.id.slice(0, 12)}… of ${money(intent.amount_received)} has no matching order${intent.metadata.order_id ? ` (says order ${intent.metadata.order_id.slice(0, 8)})` : ''}`,
  );
}

// Deadlines are applied by a timer inside the web server. Reservations still open long after they
// expired, or orders unreleased long after their hold ended, mean that timer is not running.
const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
for (const [what, query] of [
  [
    'reservation(s) still open more than an hour after expiring',
    admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'awaiting_payment')
      .lt('expires_at', hourAgo),
  ],
  [
    'delivered order(s) not released more than an hour after the hold ended',
    admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'delivered')
      .lt('release_at', hourAgo),
  ],
] as const) {
  const { count, error: failed } = await query;
  if (failed) problems.push(`Could not check for ${what}: ${failed.code}`);
  else if (count) problems.push(`${count} ${what}: the order deadlines are not being applied (is the server running?)`);
}
// Emails that keep failing. Unsent emails are normal until an email provider is configured.
{
  const { count, error: failed } = await admin
    .from('email_outbox')
    .select('id', { count: 'exact', head: true })
    .is('sent_at', null)
    .gte('attempts', 3);
  if (failed) problems.push(`Could not check the email queue: ${failed.code}`);
  else if (count) problems.push(`${count} email(s) have failed to send three or more times`);
}

console.log(
  `Checked ${orders.length} orders from the last ${days} days (${config.stripeSecretKey.includes('_test_') ? 'Stripe TEST mode' : 'LIVE'}).`,
);
console.log(
  `Charged ${money(totals.charged)}, refunded ${money(totals.refunded)}, paid to sellers ${money(totals.paidToSellers)}, currently held for buyers and sellers ${money(totals.held)}.`,
);
if (pending.length) console.log(`\nIn progress (${pending.length}):\n  ` + pending.join('\n  '));
if (problems.length) {
  console.log(`\nMISMATCHES (${problems.length}):\n  ` + problems.join('\n  '));
  process.exitCode = 1;
} else console.log('\nStripe and the orders table agree, and nothing is stuck.');
