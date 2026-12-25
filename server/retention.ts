import type { SupabaseClient } from '@supabase/supabase-js';
import { missing } from './db.js';
import { issuePhotoPath } from './orders.js';

/** How long each kind of record is kept once it is no longer needed. Review these with the privacy notice. */
export const retentionDays = {
  /** Delivery addresses, counted from when the order finished. The order itself is kept. */
  deliveryAddress: 30,
  /** Emails that have been sent or dropped. */
  sentEmail: 30,
  /** Payment-provider event IDs, kept only to recognise repeats; providers stop retrying after a few days. */
  paymentEvent: 90,
  /** Conversations, counted from their last message (privacy notice: 2 years). Kept while a report or order is open. */
  conversation: 730,
  /** Photos of a reported problem, counted from when the order was settled (plan Decision, rule ACC-10). */
  issuePhoto: 180,
};

/**
 * Deletes personal and operational records that have outlived their purpose. Order and
 * payment records are never touched here. Safe to run at any time and more than once.
 */
export async function runRetention(admin: SupabaseClient, now = Date.now()) {
  const before = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const result = { addresses: 0, emails: 0, paymentEvents: 0, messages: 0, issuePhotos: 0 };
  const count = (deleted: { data: unknown[] | null; error: { code?: string } | null }, what: string) => {
    if (deleted.error) {
      // Tables from a migration that has not been applied yet simply have nothing to clean.
      if (missing(deleted.error)) return 0;
      throw new Error(`${what} clean-up failed`);
    }
    return deleted.data?.length ?? 0;
  };
  const finished = await admin
    .from('orders')
    .select('id')
    .in('status', ['completed', 'cancelled', 'expired'])
    .lt('updated_at', before(retentionDays.deliveryAddress))
    .limit(500);
  if (finished.error && !missing(finished.error)) throw new Error('Finished orders could not be read');
  const ids = (finished.data || []).map(row => row.id as string);
  if (ids.length) {
    result.addresses = count(
      await admin.from('order_addresses').delete().in('order_id', ids).select('order_id'),
      'Delivery address',
    );
  }
  result.emails = count(
    await admin.from('email_outbox').delete().lt('sent_at', before(retentionDays.sentEmail)).select('id'),
    'Email queue',
  );
  result.paymentEvents = count(
    await admin
      .from('payment_events')
      .delete()
      .lt('received_at', before(retentionDays.paymentEvent))
      .select('event_id'),
    'Payment event',
  );
  const purged = await admin.rpc('purge_old_conversations', { p_before: before(retentionDays.conversation) });
  if (purged.error) {
    if (!missing(purged.error)) throw new Error('Conversation clean-up failed');
  } else result.messages = Number(purged.data) || 0;
  result.issuePhotos = await removeIssuePhotos(admin, before(retentionDays.issuePhoto));
  return result;
}

/**
 * Photos of a reported problem on orders settled before the given time: the stored files first, then
 * their records, so a failure part-way leaves the records for the next run. A problem still open keeps its photos.
 */
async function removeIssuePhotos(admin: SupabaseClient, before: string) {
  // A photo is always older than the settlement of its order, so only old photos need looking at.
  const old = await admin.from('order_issue_photos').select('id,order_id').lt('created_at', before).limit(500);
  if (old.error) {
    if (missing(old.error)) return 0;
    throw new Error('Problem photos could not be read');
  }
  const photos = (old.data || []) as { id: string; order_id: string }[];
  if (!photos.length) return 0;
  const settled = await admin
    .from('orders')
    .select('id')
    .in('id', [...new Set(photos.map(photo => photo.order_id))])
    .in('status', ['completed', 'cancelled', 'expired'])
    .lt('updated_at', before);
  if (settled.error) throw new Error('Settled orders could not be read');
  const orders = new Set((settled.data || []).map(row => row.id as string));
  const due = photos.filter(photo => orders.has(photo.order_id));
  if (!due.length) return 0;
  const files = await admin.storage
    .from('listing-photos')
    .remove(due.map(photo => issuePhotoPath(photo.order_id, photo.id)));
  if (files.error) throw new Error('Problem photo clean-up failed');
  const rows = await admin
    .from('order_issue_photos')
    .delete()
    .in(
      'id',
      due.map(photo => photo.id),
    )
    .select('id');
  if (rows.error) throw new Error('Problem photo clean-up failed');
  return rows.data?.length ?? 0;
}
