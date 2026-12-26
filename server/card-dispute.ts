import type { SupabaseClient } from '@supabase/supabase-js';
import { missing, must } from './db.js';
import { reportError } from './error-monitor.js';
import type { OrderRow, Payments } from './payments.js';

/** How a card dispute ended: the bank returned the money to Relofted, or gave it to the buyer. */
export type DisputeOutcome = 'won' | 'lost';

/**
 * Reads the payment provider's status for a dispute. Null while the bank is still deciding. An enquiry
 * that the bank closed without taking the money counts as won.
 */
export function disputeOutcome(status: string): DisputeOutcome | null {
  if (status === 'lost') return 'lost';
  if (status === 'won' || status === 'warning_closed') return 'won';
  return null;
}

/** The outcome of a payment's disputes together: lost if any was lost, won once all are closed, else undecided. */
export function overallOutcome(statuses: string[]): DisputeOutcome | null {
  const outcomes = statuses.map(disputeOutcome);
  if (outcomes.includes('lost')) return 'lost';
  return outcomes.length && outcomes.every(outcome => outcome === 'won') ? 'won' : null;
}

/**
 * The reference that makes a payout to the seller happen once. An order paid again after its first
 * payout was taken back (a dispute the bank decided for Relofted) needs a new one, or the provider would
 * answer with the first payout and the seller would not be paid.
 */
export const releaseKey = (order: Pick<OrderRow, 'id' | 'reversal_ref'>) =>
  `release-${order.id}` + (order.reversal_ref ? `-after-${order.reversal_ref}` : '');

/** The same for taking a payout back: a second payout needs its own reference to be taken back. */
export const reversalKey = (order: Pick<OrderRow, 'id' | 'reversal_ref'>) =>
  `reversal-${order.id}` + (order.reversal_ref ? `-after-${order.reversal_ref}` : '');

/**
 * Records the bank's decision on an order's card dispute (rule PAY-09). Repeat-safe. Returns false when
 * the database does not have the update yet.
 */
export async function closeDispute(
  admin: SupabaseClient,
  order: string,
  outcome: DisputeOutcome,
  disputeRef: string,
  event: string | null,
) {
  const result = await admin.rpc('order_dispute', {
    p_action: outcome,
    p_order: order,
    p_ref: disputeRef,
    p_event: event,
  });
  if (missing(result.error)) return false;
  must(result, 'Card dispute decision');
  return true;
}

/**
 * Asks the payment provider about every order whose card dispute is still open, and records any that
 * the bank has decided. This catches a decision whose message from the provider never arrived.
 */
export async function checkOpenDisputes(admin: SupabaseClient, payments: Pick<Payments, 'disputeResult'>) {
  const found = await admin
    .from('orders')
    .select('id,payment_ref')
    .eq('dispute_outcome', 'open')
    .order('updated_at')
    .limit(500);
  // The column arrives with a database update; until then there are no open disputes to check.
  if (missing(found.error)) return 0;
  const open = must(found, 'Open card disputes') as { id: string; payment_ref: string | null }[];
  let closed = 0;
  for (const order of open) {
    try {
      if (!order.payment_ref) continue;
      const result = await payments.disputeResult(order.payment_ref);
      if (result && (await closeDispute(admin, order.id, result.outcome, result.disputeRef, null))) closed++;
    } catch (error) {
      reportError('Card dispute check failed for order', error, { order: order.id });
    }
  }
  return closed;
}

/** The database's own words when it refuses a support decision because of a card dispute or a payout under way. */
export function disputeRefusal(error: { code?: string; message?: string } | null) {
  const message = error?.code === '23514' ? error.message || '' : '';
  return /^(The buyer's bank|This order is not waiting for a decision after a card dispute|This order is being paid to the seller|The seller has been paid for this order)/.test(
    message,
  )
    ? message
    : null;
}
