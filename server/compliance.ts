import type { Express, Request } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { missing } from './db.js';

type Authenticate = (req: Request) => Promise<{ db: SupabaseClient; user: User }>;

export const listingReportReasons = ['counterfeit', 'stolen', 'prohibited', 'misleading', 'scam', 'other'] as const;

/**
 * Relofted is for private sellers only (terms section 4). A seller confirms this once, before
 * their first listing; the time is kept on their profile. Call after the listing itself has been validated.
 */
export async function requirePrivateSeller(db: SupabaseClient, user: User, body: unknown) {
  const { private_seller } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const profile = await db.from('profiles').select('private_seller_at').eq('id', user.id).maybeSingle();
  if (profile.error) {
    // Before the database update the declaration cannot be stored; listing carries on as before.
    if (missing(profile.error)) return;
    throw new HttpError(503, 'Your listing could not be saved. Please try again.');
  }
  if (!(profile.data as { private_seller_at: string | null } | null)?.private_seller_at) {
    if (private_seller !== true)
      throw new HttpError(
        409,
        'Confirm that you are selling your own golf equipment as a private individual, not as a business.',
      );
    const confirmed = await db.rpc('confirm_private_seller');
    if (confirmed.error) throw new HttpError(503, 'Your listing could not be saved. Please try again.');
  }
}

/**
 * Replicas and damaged clubs may not be listed (plan Decision "What may be listed", rule LIST-11).
 * The seller confirms this for every new listing. Returns the time of the confirmation, kept on the listing.
 */
export function requireGenuine(body: unknown) {
  const { genuine_undamaged } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (genuine_undamaged !== true)
    throw new HttpError(
      409,
      'Confirm that the item is genuine, not a replica or counterfeit, and has no damage beyond cosmetic wear.',
    );
  return new Date().toISOString();
}

/** The listing fields without the seller's declarations, which are checked separately. */
export function withoutDeclaration(body: unknown) {
  if (!body || typeof body !== 'object') return body;
  const { private_seller: _ignored, genuine_undamaged: _confirmed, ...rest } = body as Record<string, unknown>;
  return rest;
}

const taxInput = z
  .object({
    legal_name: z.string().trim().min(2).max(100),
    date_of_birth: z.iso.date(),
    address: z.string().trim().min(5).max(300),
    tax_id_type: z.enum(['nino', 'utr']),
    tax_id: z.string().trim().min(9).max(20),
  })
  .strict();

/** Listing reports (Online Safety Act) and seller tax details (HMRC platform reporting). */
export function complianceRoutes(app: Express, authenticate: Authenticate) {
  const fail = (error: { code?: string; message?: string } | null, fallback: string) => {
    if (!error) return;
    if (missing(error)) throw new HttpError(503, 'This needs the latest database update. Please try again later.');
    // Messages raised by the database rules are written for members; anything else is not shown.
    if (['P0002', '23505', '23514', '22023', '42501'].includes(error.code || ''))
      throw new HttpError(error.code === 'P0002' ? 404 : 409, error.message || fallback);
    throw new HttpError(503, fallback);
  };

  app.post('/api/listings/:id/report', async (req, res) => {
    const { db } = await authenticate(req);
    const id = z.uuid().parse(req.params.id);
    const { reason, details } = z
      .object({ reason: z.enum(listingReportReasons), details: z.string().trim().min(1).max(2000) })
      .strict()
      .parse(req.body);
    const result = await db.rpc('report_listing', { p_listing: id, p_reason: reason, p_details: details });
    fail(result.error, 'Your report could not be sent. Please try again.');
    res.status(201).json({ ok: true });
  });

  app.get('/api/me/tax', async (req, res) => {
    const { db } = await authenticate(req);
    const result = await db.rpc('my_tax_status');
    if (result.error && missing(result.error)) {
      res.json({ tax: null });
      return;
    }
    fail(result.error, 'Your tax details could not be loaded. Please try again.');
    res.json({ tax: result.data });
  });

  app.put('/api/me/tax', async (req, res) => {
    const { db } = await authenticate(req);
    const input = taxInput.parse(req.body);
    const result = await db.rpc('save_tax_details', {
      p_legal_name: input.legal_name,
      p_date_of_birth: input.date_of_birth,
      p_address: input.address,
      p_tax_id_type: input.tax_id_type,
      p_tax_id: input.tax_id,
    });
    fail(result.error, 'Your tax details could not be saved. Please try again.');
    res.json({ tax: result.data });
  });
}
