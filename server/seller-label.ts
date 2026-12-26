import type { Express, Request } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { z } from 'zod';
import { missing, must } from './db.js';
import { HttpError } from './errors.js';
import { reportError } from './error-monitor.js';
import type { Sendcloud } from './sendcloud.js';

type Authenticate = (req: Request) => Promise<{ db: SupabaseClient; user: User }>;
type LabelRow = {
  status: string;
  label_parcel: number | null;
  label_tracking: string | null;
  label_cancelled_at: string | null;
};

/** The order's label, if Relofted bought one and it is still to be used. Null before the label migration. */
async function unusedLabel(admin: SupabaseClient, order: string) {
  const found = await admin
    .from('orders')
    .select('status,label_parcel,label_tracking,label_cancelled_at')
    .eq('id', order)
    .maybeSingle();
  if (found.error && missing(found.error)) return null;
  const row = must(found, 'Order label') as LabelRow | null;
  return row && row.status === 'paid' && row.label_parcel && !row.label_cancelled_at ? row : null;
}

/**
 * The tracking number of the label Relofted bought for an order waiting to be posted, so that the
 * seller need not type it. Null when there is none. Who may mark the order posted is decided by the
 * database, not here.
 */
export const labelTracking = async (admin: SupabaseClient, order: string) =>
  (await unusedLabel(admin, order))?.label_tracking ?? null;

/** The seller's download of the postage label Relofted bought (rule ORD-18). */
export function sellerLabelRoutes(
  app: Express,
  authenticate: Authenticate,
  admin: SupabaseClient,
  sendcloud: Pick<Sendcloud, 'labelPdf'>,
) {
  app.get('/api/orders/:id/label', async (req, res) => {
    const { db, user } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    // Row-level security returns the order only to its buyer and seller; the label is the seller's alone.
    const order = must(await db.from('orders').select('id,seller_id').eq('id', id).maybeSingle(), 'Order') as {
      seller_id: string;
    } | null;
    const label = order?.seller_id === user.id ? await unusedLabel(admin, id) : null;
    if (!label) throw new HttpError(404, 'There is no postage label to print for this order.');
    let pdf: Buffer;
    try {
      pdf = await sendcloud.labelPdf(label.label_parcel!);
    } catch (error) {
      reportError('Postage label could not be fetched for order', error, { order: id });
      throw new HttpError(503, 'The label could not be loaded. Please try again in a few minutes.');
    }
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', 'attachment; filename="relofted-postage-label.pdf"');
    res.type('application/pdf').send(pdf);
  });
}
