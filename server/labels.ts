import type { SupabaseClient } from '@supabase/supabase-js';
import { missing, must } from './db.js';
import { reportError } from './error-monitor.js';
import { parcelForCategory, parcelSizeIds, type ParcelSize } from '../shared/parcel-sizes.js';
import type { Sendcloud } from './sendcloud.js';

type LabelOrder = { id: string; listing_id: string; seller_id: string; item_pence: number; postage_code: string };
type Postal = {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  postcode: string;
  phone?: string | null;
};

/**
 * Buys the postage label for each paid order whose buyer chose a postage service and which has no
 * label yet (plan task 10), and records it on the order. Safe to run repeatedly and from two servers:
 * the carrier makes one label per order however often it is asked, and the database records it once.
 * A label that cannot be made is reported, with nothing about a person, and tried again next run.
 */
export async function buyLabels(admin: SupabaseClient, sendcloud: Pick<Sendcloud, 'createLabel'>) {
  const result = { labels_bought: 0, labels_failed: 0 };
  const due = await admin
    .from('orders')
    .select('id,listing_id,seller_id,item_pence,postage_code')
    .eq('status', 'paid')
    .not('postage_code', 'is', null)
    .is('label_parcel', null)
    .order('paid_at')
    .limit(20);
  // The label columns arrive with a migration; until it is applied there is nothing to do.
  if (due.error && missing(due.error)) return result;
  for (const order of must(due, 'Orders waiting for a label') as unknown as LabelOrder[]) {
    try {
      const listing = must(
        await admin.from('listings').select('category,parcel_size').eq('id', order.listing_id).maybeSingle(),
        'Listing for label',
      ) as { category: string; parcel_size: string | null } | null;
      const from = must(
        await admin
          .from('seller_addresses')
          .select('name,line1,line2,city,postcode,phone')
          .eq('seller_id', order.seller_id)
          .maybeSingle(),
        'Sending address for label',
      ) as Postal | null;
      const to = must(
        await admin
          .from('order_addresses')
          .select('name,line1,line2,city,postcode')
          .eq('order_id', order.id)
          .maybeSingle(),
        'Delivery address for label',
      ) as Postal | null;
      if (!listing || !from || !to)
        throw new Error(
          `The ${!listing ? 'listing' : !from ? "seller's sending address" : 'delivery address'} is missing`,
        );
      const size = (parcelSizeIds as string[]).includes(listing.parcel_size || '')
        ? (listing.parcel_size as ParcelSize)
        : parcelForCategory(listing.category);
      const label = await sendcloud.createLabel({
        order: order.id,
        option: order.postage_code,
        size,
        // Named one by one: the carrier is sent only what a label needs.
        from: {
          name: from.name,
          line1: from.line1,
          line2: from.line2 || '',
          city: from.city,
          postcode: from.postcode,
          phone: from.phone || '',
        },
        to: { name: to.name, line1: to.line1, line2: to.line2 || '', city: to.city, postcode: to.postcode },
        itemPence: order.item_pence,
      });
      must(
        await admin.rpc('order_set_label', {
          p_order: order.id,
          p_shipment: label.shipment,
          p_parcel: label.parcel,
          p_tracking: `${label.carrier} ${label.tracking}`.trim(),
        }),
        'Label record',
      );
      result.labels_bought++;
    } catch (error) {
      result.labels_failed++;
      reportError('Postage label could not be made for order', error, { order: order.id });
    }
  }
  return result;
}

/**
 * Cancels the label of each order that was cancelled before the seller posted, so that Relofted is
 * not charged for postage nobody used. Repeat-safe.
 */
export async function cancelUnusedLabels(admin: SupabaseClient, sendcloud: Pick<Sendcloud, 'cancel'>) {
  const result = { labels_cancelled: 0, labels_failed: 0 };
  const unused = await admin
    .from('orders')
    .select('id,label_shipment')
    .eq('status', 'cancelled')
    .not('label_parcel', 'is', null)
    .is('label_cancelled_at', null)
    .is('dispatched_at', null)
    .order('updated_at')
    .limit(20);
  if (unused.error && missing(unused.error)) return result;
  for (const order of must(unused, 'Unused labels') as unknown as { id: string; label_shipment: string }[]) {
    try {
      if (!(await sendcloud.cancel(order.label_shipment))) throw new Error('The carrier would not cancel the label');
      must(await admin.rpc('order_label_cancelled', { p_order: order.id }), 'Label cancellation record');
      result.labels_cancelled++;
    } catch (error) {
      result.labels_failed++;
      reportError('Postage label could not be cancelled for order', error, { order: order.id });
    }
  }
  return result;
}
