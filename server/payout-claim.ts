import type { SupabaseClient } from '@supabase/supabase-js';
import { missing } from './db.js';

/**
 * Claims an order just before its seller is paid (rule PAY-08), so that a refund or a card dispute
 * cannot move it while the payment provider is being asked to pay. False means another run holds it,
 * or the order is no longer due: do not pay.
 */
export async function claimRelease(admin: SupabaseClient, order: string) {
  const claimed = await admin.rpc('order_claim_release', { p_order: order });
  // Before the database has this rule, payouts go ahead as they always did.
  if (claimed.error) {
    if (missing(claimed.error)) return true;
    throw new Error('Payout claim failed');
  }
  return claimed.data !== false;
}

/** Gives the claim up, after a payout the provider certainly did not make, so support can act on the order. */
export async function unclaimRelease(admin: SupabaseClient, order: string) {
  const freed = await admin.rpc('order_unclaim_release', { p_order: order });
  if (freed.error && !missing(freed.error)) throw new Error('Payout claim could not be given up');
}

const refusedOutright = ['StripeInvalidRequestError', 'StripePermissionError', 'StripeAuthenticationError'];
const neverSent = ['Order has no payment to release', 'Payment has no charge to release from'];

/**
 * True only when the payout certainly did not happen: the provider refused the request, or it was never
 * sent. A lost connection or an unclear answer may hide a payout that was made, so the claim is kept
 * and the payout is tried again with the same reference.
 */
export function definitelyNotPaid(error: unknown) {
  if (!(error instanceof Error)) return false;
  return refusedOutright.includes((error as { type?: string }).type || '') || neverSent.includes(error.message);
}
