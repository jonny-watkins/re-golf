import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkOpenDisputes,
  disputeOutcome,
  disputeRefusal,
  overallOutcome,
  releaseKey,
  reversalKey,
} from '../server/card-dispute';
import { handlePaymentEvent } from '../server/orders';
import type { PaymentEvent } from '../server/payments';

type Row = Record<string, any>;
/** Just enough of the database client for the dispute code paths. */
function fakeAdmin(orders: Row[], rpcError?: (name: string, args: Row) => { code: string; message?: string } | null) {
  const calls: Row[] = [];
  const from = () => {
    let rows = orders;
    const query: Row = {
      select: () => query,
      order: () => query,
      limit: () => query,
      eq: (key: string, value: unknown) => {
        rows = rows.filter(row => row[key] === value);
        return query;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
    };
    return query;
  };
  const rpc = async (name: string, args: Row = {}) => {
    calls.push({ rpc: name, ...args });
    return { data: {}, error: rpcError?.(name, args) ?? null };
  };
  return { client: { from, rpc } as unknown as SupabaseClient, calls };
}
const quietly = async (work: () => Promise<unknown>) => {
  const logged = console.error;
  console.error = () => {};
  try {
    return await work();
  } finally {
    console.error = logged;
  }
};

// Rule: PAY-09 (docs/rules-register.md)
test("the payment provider's dispute statuses are read as won, lost or still undecided", () => {
  assert.equal(disputeOutcome('lost'), 'lost');
  assert.equal(disputeOutcome('won'), 'won');
  // An enquiry the bank closed without taking the money.
  assert.equal(disputeOutcome('warning_closed'), 'won');
  for (const open of ['needs_response', 'under_review', 'warning_needs_response', 'warning_under_review', 'other'])
    assert.equal(disputeOutcome(open), null);
  assert.equal(overallOutcome([]), null);
  assert.equal(overallOutcome(['won', 'under_review']), null, 'one dispute is still open');
  assert.equal(overallOutcome(['won', 'warning_closed']), 'won');
  assert.equal(overallOutcome(['under_review', 'lost']), 'lost');
});

// Rule: PAY-09 (docs/rules-register.md)
test("the bank's decision reaches the order from the provider's message, and from the check that catches a missed one", async () => {
  const closed: PaymentEvent = {
    id: 'evt_9',
    type: 'chargeback_closed',
    paymentRef: 'pi_1',
    disputeRef: 'dp_1',
    outcome: 'lost',
  };
  const admin = fakeAdmin([{ id: 'o1', payment_ref: 'pi_1' }]);
  await handlePaymentEvent(admin.client, closed);
  assert.deepEqual(admin.calls, [
    { rpc: 'order_dispute', p_action: 'lost', p_order: 'o1', p_ref: 'dp_1', p_event: 'evt_9' },
  ]);
  // A payment Relofted does not know is reported, not retried for ever.
  const unknown = fakeAdmin([]);
  await quietly(() => handlePaymentEvent(unknown.client, closed));
  assert.equal(unknown.calls.length, 0);
  // A refusal (the opening message has not arrived yet, or the seller is being paid at this moment)
  // fails the message, so the provider sends it again.
  await assert.rejects(
    handlePaymentEvent(fakeAdmin([{ id: 'o1', payment_ref: 'pi_1' }], () => ({ code: '23514' })).client, closed),
    /Card dispute decision/,
  );
  // A database without the update is left alone.
  await handlePaymentEvent(fakeAdmin([{ id: 'o1', payment_ref: 'pi_1' }], () => ({ code: 'PGRST202' })).client, closed);

  // A "won" message is not taken at its word: another dispute on the same payment may still be open,
  // or lost. The provider is asked about them all, and only its overall answer is recorded.
  const won: PaymentEvent = { ...closed, id: 'evt_10', outcome: 'won' };
  const overall = async (answer: 'won' | 'lost' | null) => {
    const db = fakeAdmin([{ id: 'o1', payment_ref: 'pi_1' }]);
    await handlePaymentEvent(db.client, won, {
      disputeResult: async () => (answer ? { disputeRef: 'dp_2', outcome: answer } : null),
    });
    return db.calls.map(call => `${call.p_action} ${call.p_ref}`);
  };
  assert.deepEqual(await overall(null), []);
  assert.deepEqual(await overall('won'), ['won dp_2']);
  assert.deepEqual(await overall('lost'), ['lost dp_2']);

  // The check: only orders whose dispute is open are asked about, and one failure does not stop the rest.
  const asked: string[] = [];
  const payments = {
    disputeResult: async (paymentRef: string) => {
      asked.push(paymentRef);
      if (paymentRef === 'pi_broken') throw new Error('provider unavailable');
      if (paymentRef === 'pi_won') return { disputeRef: 'dp_won', outcome: 'won' as const };
      if (paymentRef === 'pi_lost') return { disputeRef: 'dp_lost', outcome: 'lost' as const };
      return null;
    },
  };
  const checked = fakeAdmin([
    { id: 'broken', payment_ref: 'pi_broken', dispute_outcome: 'open' },
    { id: 'waiting', payment_ref: 'pi_waiting', dispute_outcome: 'open' },
    { id: 'won', payment_ref: 'pi_won', dispute_outcome: 'open' },
    { id: 'lost', payment_ref: 'pi_lost', dispute_outcome: 'open' },
    { id: 'done', payment_ref: 'pi_done', dispute_outcome: 'lost' },
    { id: 'ordinary', payment_ref: 'pi_ordinary', dispute_outcome: null },
  ]);
  assert.equal(await quietly(() => checkOpenDisputes(checked.client, payments)), 2);
  assert.deepEqual(asked, ['pi_broken', 'pi_waiting', 'pi_won', 'pi_lost']);
  assert.deepEqual(checked.calls, [
    { rpc: 'order_dispute', p_action: 'won', p_order: 'won', p_ref: 'dp_won', p_event: null },
    { rpc: 'order_dispute', p_action: 'lost', p_order: 'lost', p_ref: 'dp_lost', p_event: null },
  ]);
});

// Rule: PAY-09 (docs/rules-register.md)
test('a seller paid again after a dispute is won gets a new payout, not the answer to the first', () => {
  assert.equal(releaseKey({ id: 'o1' }), 'release-o1');
  assert.equal(reversalKey({ id: 'o1', reversal_ref: null }), 'reversal-o1');
  assert.equal(releaseKey({ id: 'o1', reversal_ref: 'trr_1' }), 'release-o1-after-trr_1');
  assert.equal(reversalKey({ id: 'o1', reversal_ref: 'trr_1' }), 'reversal-o1-after-trr_1');
});

// Rule: PAY-09 (docs/rules-register.md)
test("support is told in the database's own words why a decision is refused during a card dispute", () => {
  const open = "The buyer's bank has not decided this card dispute yet. Nothing can be paid or refunded until it does.";
  assert.equal(disputeRefusal({ code: '23514', message: open }), open);
  const paying = 'This order is being paid to the seller. Try again in a few minutes.';
  assert.equal(disputeRefusal({ code: '23514', message: paying }), paying);
  assert.equal(disputeRefusal({ code: '23514', message: 'Order is not in dispute' }), null);
  assert.equal(disputeRefusal({ code: 'XX000', message: open }), null);
  assert.equal(disputeRefusal(null), null);
});
