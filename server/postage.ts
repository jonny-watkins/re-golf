import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './errors.js';
import { reportError } from './error-monitor.js';
import { parcelForCategory, parcelSizeIds, type ParcelSize } from '../shared/parcel-sizes.js';
import type { PostageOption, Sendcloud } from './sendcloud.js';

/**
 * The postage services a buyer can choose for a listing, cheapest first, each at its full cost
 * (Decision "Who pays postage": the buyer pays postage at cost price).
 *
 * Null means there is nothing to choose and postage is the fixed charge, with the seller arranging
 * it: postage labels are not switched on, the seller has not saved a sending address, the listing is
 * not on sale, or the prices could not be had just now. `admin` is the server's own database access:
 * the seller's postcode is read to price the parcel and is never sent to the buyer.
 */
export async function postageOptions(
  admin: SupabaseClient,
  sendcloud: Pick<Sendcloud, 'options'> | null,
  listingId: string,
): Promise<PostageOption[] | null> {
  if (!sendcloud) return null;
  const listing = await admin
    .from('listings')
    .select('seller_id,category,parcel_size,status')
    .eq('id', listingId)
    .maybeSingle();
  const item = listing.data as {
    seller_id: string;
    category: string;
    parcel_size: string | null;
    status: string;
  } | null;
  if (listing.error || !item || item.status !== 'active') return null;
  const address = await admin.from('seller_addresses').select('postcode').eq('seller_id', item.seller_id).maybeSingle();
  const postcode = (address.data as { postcode: string } | null)?.postcode;
  if (address.error || !postcode) return null;
  const size = (parcelSizeIds as string[]).includes(item.parcel_size || '')
    ? (item.parcel_size as ParcelSize)
    : parcelForCategory(item.category);
  try {
    const options = await sendcloud.options(size, postcode);
    return options.length ? options : null;
  } catch (error) {
    // Nothing about the listing or its seller is reported: only that prices could not be had.
    reportError('Postage prices could not be loaded', error);
    return null;
  }
}

/**
 * The service a buyer chose, checked against what is offered now (rule FEE-08). Null when there is
 * nothing to choose and the buyer chose nothing: the fixed charge applies. Refuses, with words the
 * buyer can act on, a missing or unknown choice and a price that is not the one the buyer was shown,
 * so nobody is charged a postage price they have not seen.
 */
export function chosenPostage(
  options: PostageOption[] | null,
  code: string | undefined,
  shownPence: number | undefined,
): PostageOption | null {
  if (!options) {
    if (code === undefined) return null;
    throw new HttpError(503, 'Postage prices could not be loaded. You have not been charged; please try again.');
  }
  if (code === undefined) throw new HttpError(409, 'Choose a postage service, then pay.');
  const option = options.find(candidate => candidate.code === code);
  if (!option) throw new HttpError(409, 'That postage service is no longer offered. Choose another, then pay.');
  if (option.pence !== shownPence)
    throw new HttpError(409, 'The price of postage has changed. Check the new total, then pay.');
  return option;
}
