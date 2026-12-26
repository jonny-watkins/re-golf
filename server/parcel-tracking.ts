import type { SupabaseClient } from '@supabase/supabase-js';
import { missing, must } from './db.js';
import { reportError } from './error-monitor.js';
import type { Sendcloud } from './sendcloud.js';

/** One step in a parcel's journey, as Sendcloud reports it. */
export type TrackingEvent = { phase: string; exception: string | null };

// The carrier physically has the parcel, or has tried to hand it over.
const withCarrier = new Set([
  'dropped',
  'accepted',
  'sorted',
  'in_transit',
  'customs',
  'in_delivery',
  'attempted',
  'pup',
]);

/**
 * What a parcel's tracking means for its order (rule ORD-19): 'delivered' once the carrier says so,
 * 'posted' once the carrier has it, and null before that. Anything this code does not know moves
 * nothing. Sendcloud's own "set to delivered without confirmation from the carrier" is not a delivery.
 */
export function parcelProgress(events: TrackingEvent[]): 'posted' | 'delivered' | null {
  if (events.some(event => event.phase === 'delivered')) return 'delivered';
  return events.some(event => withCarrier.has(event.phase) || event.phase === 'delivery_forced') ? 'posted' : null;
}

/**
 * Asks the carrier about each parcel sent with a label Relofted bought and not yet delivered, and
 * moves its order on: posted at the carrier's first scan, delivered (which starts the buyer's time
 * to check the item) at the carrier's delivery. Safe to repeat; one failure does not stop the rest.
 */
export async function followParcels(admin: SupabaseClient, sendcloud: Pick<Sendcloud, 'tracking'>) {
  const result = { tracked_posted: 0, tracked_delivered: 0, tracking_failed: 0 };
  const due = await admin
    .from('orders')
    .select('id,status,label_tracking')
    .in('status', ['paid', 'dispatched'])
    .not('label_parcel', 'is', null)
    .is('label_cancelled_at', null)
    .order('updated_at')
    .limit(100);
  // The label columns arrive with a migration; until it is applied there is nothing to follow.
  if (due.error && missing(due.error)) return result;
  type Followed = { id: string; status: string; label_tracking: string };
  for (const order of must(due, 'Parcels to follow') as unknown as Followed[]) {
    try {
      // Stored as "Carrier number": the carrier is asked by the number alone.
      const number = order.label_tracking.trim().split(/\s+/).pop()!;
      const progress = parcelProgress(await sendcloud.tracking(number));
      if (!progress) continue;
      if (order.status === 'paid') {
        must(await admin.rpc('order_label_posted', { p_order: order.id }), 'Posted record');
        result.tracked_posted++;
      }
      if (progress === 'delivered') {
        must(
          await admin.rpc('order_system', {
            p_action: 'mark_delivered',
            p_order: order.id,
            p_ref: null,
            p_event: null,
          }),
          'Delivered record',
        );
        result.tracked_delivered++;
      }
    } catch (error) {
      result.tracking_failed++;
      reportError('Parcel tracking could not be followed for order', error, { order: order.id });
    }
  }
  return result;
}
