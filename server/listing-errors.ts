import { HttpError } from './errors.js';

/**
 * Why a listing could not be saved, in words the seller can act on. The database refuses a
 * category or parcel size it does not know: either it has not had the update that adds it yet,
 * or it is a category that can no longer be listed.
 */
export function listingSaveError(error: { code?: string; message?: string }, fallback: string) {
  const message = error.message || '';
  if (error.code === '23514' && /can no longer be listed/.test(message)) return new HttpError(409, message);
  // The database's own check of the seller's two confirmations (rules LIST-09 and LIST-11).
  if (error.code === '23514' && /^Confirm that (you are selling|the item is genuine)/.test(message))
    return new HttpError(409, message);
  if (error.code === '23514' && /listings_(category|parcel_size)_check/.test(message))
    return new HttpError(
      409,
      'That category or parcel size is not available yet. Please choose another or try again later.',
    );
  return new HttpError(503, fallback);
}
