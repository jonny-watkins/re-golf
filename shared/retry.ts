/**
 * After a request to buy fails, should the next try count as the same request?
 *
 * Each try to buy carries a request number, so that a request the server did receive is not made
 * twice. When the connection was lost, or the answer could not be read, the server may have acted:
 * the same number is kept. When the server answered with a refusal, it has finished with that
 * request (and may have given up the reservation), so the next try must be a new one.
 */
export function sameRequestNextTry(error: unknown) {
  // fetch reports a lost connection as a TypeError, and an unreadable answer as a SyntaxError.
  return error instanceof TypeError || error instanceof SyntaxError;
}
