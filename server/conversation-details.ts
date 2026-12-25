import type { SupabaseClient } from '@supabase/supabase-js';
import { missing } from './db.js';
import { reportError } from './error-monitor.js';

/**
 * What a member is shown about a conversation beyond its messages: the other member's display
 * name, and whether the club is still on sale. Members cannot read each other's profiles, or a
 * listing that is no longer on sale, so the server looks these up with its own key and passes
 * on only these two things (rule ACC-09).
 */
type Thread = { id: string; listing_id: string; buyer_id: string; seller_id: string };
export type ListingState = 'on sale' | 'sold' | 'withdrawn';

const otherMember = (thread: Thread, userId: string) =>
  thread.buyer_id === userId ? thread.seller_id : thread.buyer_id;

/**
 * Adds `other_name` and `listing_state` to conversations the caller is already allowed to see.
 * A failed lookup leaves them empty: it must never stop the conversations loading.
 */
export async function describeConversations<T extends Thread>(
  admin: SupabaseClient | null,
  threads: T[],
  userId: string,
): Promise<(T & { other_name?: string; listing_state?: ListingState })[]> {
  if (!admin || !threads.length) return threads;
  const others = [...new Set(threads.map(thread => otherMember(thread, userId)))];
  const listings = [...new Set(threads.map(thread => thread.listing_id))];
  const [profiles, items] = await Promise.all([
    admin.from('profiles').select('id,display_name').in('id', others),
    admin.from('listings').select('id,status').in('id', listings),
  ]);
  const names = new Map((profiles.data || []).map(row => [row.id as string, row.display_name as string]));
  const statuses = new Map((items.data || []).map(row => [row.id as string, row.status as string]));
  return threads.map(thread => {
    const status = statuses.get(thread.listing_id);
    return {
      ...thread,
      other_name: names.get(otherMember(thread, userId)) || '',
      listing_state: items.error
        ? undefined
        : status === 'sold'
          ? 'sold'
          : status === 'active' || status === 'reserved'
            ? 'on sale'
            : 'withdrawn',
    };
  });
}

/** The display name of the person who wrote to `recipient` in a conversation, or '' if it cannot be found. */
export async function messageSender(admin: SupabaseClient, conversationId: string, recipient: string) {
  try {
    const thread = await admin
      .from('conversations')
      .select('id,buyer_id,seller_id')
      .eq('id', conversationId)
      .maybeSingle();
    if (!thread.data || ![thread.data.buyer_id, thread.data.seller_id].includes(recipient)) return '';
    const sender = otherMember(thread.data as Thread, recipient);
    const profile = await admin.from('profiles').select('id,display_name').eq('id', sender).maybeSingle();
    return String(profile.data?.display_name || '');
  } catch {
    return '';
  }
}

/**
 * Records how far a member has read in a conversation, which clears its "New message" mark.
 * Done with the member's own access as an update, then an insert if there was nothing to update:
 * the database lets a member change only `last_read_id`, so it refuses a combined insert-or-update.
 * Returns false if the place could not be saved. Never throws: the messages must still be shown.
 */
export async function recordRead(db: SupabaseClient, conversationId: string, userId: string, messageId: number) {
  try {
    const moved = await db
      .from('conversation_reads')
      .update({ last_read_id: messageId })
      .eq('conversation_id', conversationId)
      .eq('user_id', userId)
      .select('conversation_id');
    let error = moved.error;
    if (!error && !moved.data?.length) {
      const added = await db
        .from('conversation_reads')
        .insert({ conversation_id: conversationId, user_id: userId, last_read_id: messageId });
      // 23505: the same member read it in another tab at the same moment, which has recorded it.
      error = added.error?.code === '23505' ? null : added.error;
    }
    // The table arrives with a later migration; until then there is nothing to record.
    if (!error || missing(error)) return true;
    reportError('Read place could not be saved for conversation', undefined, {
      conversation: conversationId,
      code: String(error.code || ''),
    });
    return false;
  } catch (error) {
    reportError('Read place could not be saved for conversation', error, { conversation: conversationId });
    return false;
  }
}
