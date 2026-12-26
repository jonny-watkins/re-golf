/** The parts of an order that decide how its parcel is posted and what the seller is paid. */
export type SellerPostageOrder = {
  item_pence: number;
  delivery_pence: number;
  partial_item_pence?: number | null;
  postage_name?: string | null;
  label_at?: string | null;
  label_cancelled_at?: string | null;
};

const money = (pence: number) => `£${(pence / 100).toFixed(2)}`;
const hasLabel = (order: SellerPostageOrder) => Boolean(order.label_at && !order.label_cancelled_at);

/**
 * How the seller posts the parcel: with the 'label' Relofted has bought, with a label still being
 * 'prepar[ed]' (the buyer chose a service; the label follows within minutes of payment), or by their
 * 'own' arrangement. Shown by the browser; the server decides (rules ORD-17 and ORD-18).
 */
export function sellerPostage(order: SellerPostageOrder): 'label' | 'preparing' | 'own' {
  if (hasLabel(order)) return 'label';
  return order.postage_name ? 'preparing' : 'own';
}

/** What the seller will be paid, in words (rule FEE-09). The server pays; this only shows the same sum. */
export function sellerReceives(order: SellerPostageOrder) {
  const partial = order.partial_item_pence || 0;
  const less = partial ? ` − partial refund ${money(partial)}` : '';
  if (hasLabel(order))
    return partial
      ? `You receive ${money(order.item_pence - partial)} (item ${money(order.item_pence)}${less}; Relofted has paid the postage)`
      : `You receive ${money(order.item_pence)} (the item price; Relofted has paid the postage)`;
  return `You receive ${money(order.item_pence + order.delivery_pence - partial)} (item ${money(order.item_pence)} + postage ${money(order.delivery_pence)}${less})`;
}
