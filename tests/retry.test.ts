import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRequestNextTry } from '../shared/retry';

test('a failed purchase is tried again as the same request only when the server may not have answered', () => {
  // A lost connection, or an answer that could not be read: the server may have reserved the item.
  assert.equal(sameRequestNextTry(new TypeError('Failed to fetch')), true);
  assert.equal(sameRequestNextTry(new SyntaxError('Unexpected token < in JSON')), true);
  // The server refused in words: that request is finished, and the next try is a new one.
  assert.equal(
    sameRequestNextTry(new Error('The price of postage has changed. Check the new total, then pay.')),
    false,
  );
  assert.equal(sameRequestNextTry('refused'), false);
});
