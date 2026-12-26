import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existingRefund } from '../server/refund-lookup';

test('a refund already made for an order is found, so it is not asked for twice', () => {
  const order = 'order-1';
  const full = { id: 're_full', status: 'succeeded', metadata: { order_id: order } };
  const part = { id: 're_part', status: 'succeeded', metadata: { order_id: order, kind: 'partial' } };
  // Nothing made yet.
  assert.equal(existingRefund([], order, 'full'), null);
  // The full refund and the agreed part are told apart: one must not be taken for the other.
  assert.equal(existingRefund([part], order, 'full'), null);
  assert.equal(existingRefund([full], order, 'partial'), null);
  assert.equal(existingRefund([part, full], order, 'full'), 're_full');
  assert.equal(existingRefund([part, full], order, 'partial'), 're_part');
  // A refund still on its way to the buyer counts; one that failed or was cancelled does not.
  assert.equal(existingRefund([{ ...full, status: 'pending' }], order, 'full'), 're_full');
  assert.equal(existingRefund([{ ...full, status: 'failed' }], order, 'full'), null);
  assert.equal(existingRefund([{ ...full, status: 'canceled' }], order, 'full'), null);
  // A refund that does not name this order (made by hand in the provider's dashboard, say) is not
  // taken as the site's own.
  assert.equal(existingRefund([{ id: 're_hand', status: 'succeeded', metadata: {} }], order, 'full'), null);
  assert.equal(existingRefund([{ id: 're_hand', status: 'succeeded', metadata: null }], order, 'full'), null);
  assert.equal(existingRefund([{ ...full, metadata: { order_id: 'order-2' } }], order, 'full'), null);
});
