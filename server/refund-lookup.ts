/**
 * Finds a refund the site has already made for an order, among the refunds the payment provider
 * holds for its payment. Used before asking for a refund: if the record of one was lost (the server
 * stopped between the provider's answer and the database write), it is found here and not asked for
 * again. The provider itself only remembers a repeated request for about a day.
 */
type Refund = { id: string; status: string | null; metadata?: Record<string, string> | null };

export function existingRefund(refunds: Refund[], orderId: string, kind: 'full' | 'partial') {
  const found = refunds.find(
    refund =>
      refund.metadata?.order_id === orderId &&
      (refund.metadata.kind === 'partial') === (kind === 'partial') &&
      refund.status !== 'failed' &&
      refund.status !== 'canceled',
  );
  return found?.id ?? null;
}
