import type { Express, Request } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { HttpError } from './errors.js';
import { missing } from './db.js';
import { sendingAddressInput } from '../shared/parcels.js';

type Authenticate = (req: Request) => Promise<{ db: SupabaseClient; user: User }>;
const addressColumns = 'name,line1,line2,city,postcode,phone,updated_at';

/**
 * The seller's sending address, kept privately for postage labels (it is printed on the label as
 * where the parcel comes from). Only its owner can read or change it; buyers never see it in the app.
 */
export function shippingRoutes(app: Express, authenticate: Authenticate) {
  const unavailable = () => new HttpError(503, 'This needs the latest database update. Please try again later.');

  app.get('/api/me/sending-address', async (req, res) => {
    const { db, user } = await authenticate(req);
    const found = await db.from('seller_addresses').select(addressColumns).eq('seller_id', user.id).maybeSingle();
    if (found.error) {
      if (missing(found.error)) {
        res.json({ address: null, available: false });
        return;
      }
      throw new HttpError(503, 'Your sending address could not be loaded. Please try again.');
    }
    res.json({ address: found.data, available: true });
  });

  app.put('/api/me/sending-address', async (req, res) => {
    const { db, user } = await authenticate(req);
    const parsed = sendingAddressInput.safeParse(req.body);
    if (!parsed.success)
      throw new HttpError(400, parsed.error.issues[0]?.message || 'Check the address and try again.');
    const saved = await db
      .from('seller_addresses')
      .upsert({ seller_id: user.id, ...parsed.data, updated_at: new Date().toISOString() })
      .select(addressColumns)
      .single();
    if (saved.error) {
      if (missing(saved.error)) throw unavailable();
      throw new HttpError(503, 'Your sending address could not be saved. Please try again.');
    }
    res.json({ address: saved.data });
  });
}
