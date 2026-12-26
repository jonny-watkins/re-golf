/** The money columns of an order that the reconciliation check compares with Stripe. */
export type SettledOrder = {
  funds: string;
  total_pence: number;
  item_pence: number;
  delivery_pence: number;
  /** Set when the buyer accepted a partial refund: the part of the item price given back, and the whole amount refunded. */
  partial_item_pence?: number | null;
  partial_refund_pence?: number | null;
  /** Set when Relofted bought the postage label: the seller is then not paid the postage. */
  label_parcel?: number | null;
  /** 'lost' when the buyer's bank took the payment back after a card dispute. */
  dispute_outcome?: string | null;
  /** The payment provider's reference for a full refund ("re_..."); after a lost dispute, the dispute's instead. */
  refund_ref?: string | null;
};

/**
 * What Stripe should show for an order whose money has stopped moving: how much went back to the buyer
 * and how much the seller has. Null while money is still held in between (due, or an unknown state).
 */
export function expectedMoney(order: SettledOrder): { refunded: number; transferred: number } | null {
  const partRefund = order.partial_refund_pence ?? 0;
  const sellerShare =
    order.item_pence + (order.label_parcel ? 0 : order.delivery_pence) - (order.partial_item_pence ?? 0);
  switch (order.funds) {
    case 'held':
      return { refunded: 0, transferred: 0 };
    case 'released':
      return { refunded: partRefund, transferred: sellerShare };
    case 'refunded':
      // After a lost card dispute the bank took the money. Stripe shows only what Relofted itself had
      // refunded before that: everything, a partial refund, or nothing.
      if (order.dispute_outcome === 'lost')
        return { refunded: order.refund_ref?.startsWith('re_') ? order.total_pence : partRefund, transferred: 0 };
      return { refunded: order.total_pence, transferred: 0 };
    case 'reversed':
      // The payout was taken back. A partial refund already made stays with the buyer.
      return { refunded: partRefund, transferred: 0 };
    default:
      return null;
  }
}

/**
 * Whether an order has waited too long, given the minutes since it last changed. Money due to move
 * (a refund, a payout, a payout being taken back) should move within the hour, except a payout to a
 * seller who cannot be paid yet. While a bank is deciding a card dispute nothing can move, which is
 * normal for weeks; after about four months something has been missed.
 */
export function overdue(
  order: Pick<SettledOrder, 'funds' | 'dispute_outcome'>,
  sellerCanBePaid: boolean,
  minutes: number,
) {
  if (order.dispute_outcome === 'open') return minutes > 120 * 24 * 60;
  if (!['release_due', 'refund_due', 'reversal_due'].includes(order.funds)) return false;
  if (order.funds === 'release_due' && !sellerCanBePaid) return false;
  return minutes > 60;
}
