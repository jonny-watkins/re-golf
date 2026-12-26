import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedMoney, overdue } from '../server/reconcile-expect';

// £100 item, £5.95 delivery, £5.70 buyer fee.
const order = { total_pence: 11165, item_pence: 10000, delivery_pence: 595 };

test('the money check knows how long money may wait before it is a fault', () => {
  const hour = 60,
    day = 24 * hour;
  // A refund, a payout or a payout being taken back should move within the hour.
  for (const funds of ['refund_due', 'release_due', 'reversal_due']) {
    assert.equal(overdue({ funds }, true, 59), false, funds);
    assert.equal(overdue({ funds }, true, 61), true, funds);
  }
  // A seller who has not set up payouts can wait as long as they take.
  assert.equal(overdue({ funds: 'release_due' }, false, 30 * day), false);
  assert.equal(overdue({ funds: 'refund_due' }, false, 61), true);
  // While a bank decides a card dispute, nothing can move: that is not a fault for about four months.
  for (const funds of ['refund_due', 'held', 'reversed']) {
    assert.equal(overdue({ funds, dispute_outcome: 'open' }, true, 119 * day), false, funds);
    assert.equal(overdue({ funds, dispute_outcome: 'open' }, true, 121 * day), true, funds);
  }
  // Money that is not due to move is never overdue.
  assert.equal(overdue({ funds: 'held' }, true, 400 * day), false);
  assert.equal(overdue({ funds: 'released', dispute_outcome: 'won' }, true, 400 * day), false);
});

// Rules: FEE-05, FEE-06, PAY-09 (docs/rules-register.md)
test('the money check expects from Stripe what the order rules say was paid and refunded', () => {
  assert.deepEqual(expectedMoney({ ...order, funds: 'held' }), { refunded: 0, transferred: 0 });
  // The seller gets the item price and the delivery charge; the fee stays with Relofted.
  assert.deepEqual(expectedMoney({ ...order, funds: 'released' }), { refunded: 0, transferred: 10595 });
  // A full refund gives back everything, including the fee.
  assert.deepEqual(expectedMoney({ ...order, funds: 'refunded' }), { refunded: 11165, transferred: 0 });
  assert.deepEqual(expectedMoney({ ...order, funds: 'reversed' }), { refunded: 0, transferred: 0 });
  // An accepted partial refund of £20: the buyer gets £20 plus a fifth of the fee, the seller £20 less.
  const partial = { ...order, partial_item_pence: 2000, partial_refund_pence: 2114 };
  assert.deepEqual(expectedMoney({ ...partial, funds: 'released' }), { refunded: 2114, transferred: 8595 });
  assert.deepEqual(expectedMoney({ ...partial, funds: 'reversed' }), { refunded: 2114, transferred: 0 });
  // Nothing is over-paid: refund plus payout never exceeds what the buyer paid.
  assert.ok(2114 + 8595 <= order.total_pence);
  // A card dispute the bank decided for the buyer (rule PAY-09): the bank took the money, so Stripe shows
  // no refund by Relofted and nothing left with the seller. One decided for Relofted changes nothing.
  assert.deepEqual(expectedMoney({ ...order, funds: 'refunded', dispute_outcome: 'lost' }), {
    refunded: 0,
    transferred: 0,
  });
  // What Relofted had itself refunded before the bank decided is still what Stripe shows.
  assert.deepEqual(expectedMoney({ ...order, funds: 'refunded', dispute_outcome: 'lost', refund_ref: 're_1' }), {
    refunded: 11165,
    transferred: 0,
  });
  assert.deepEqual(
    expectedMoney({
      ...order,
      funds: 'refunded',
      dispute_outcome: 'lost',
      refund_ref: 'dp_1',
      partial_refund_pence: 2114,
    }),
    { refunded: 2114, transferred: 0 },
  );
  assert.deepEqual(expectedMoney({ ...order, funds: 'released', dispute_outcome: 'won' }), {
    refunded: 0,
    transferred: 10595,
  });
  // Money still on its way has no settled answer yet.
  for (const funds of ['release_due', 'refund_due', 'reversal_due', 'none'])
    assert.equal(expectedMoney({ ...order, funds }), null, funds);
});
