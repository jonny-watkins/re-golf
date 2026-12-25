import { z } from 'zod';
import {
  categories,
  conditions,
  handednessOptions,
  isClub,
  shaftFlexOptions,
  type Category,
} from './listing-options.js';
import { parcelSizeIds } from './parcel-sizes.js';

export * from './listing-options.js';
export const listingInput = z
  .object({
    name: z.string().trim().min(1).max(70),
    brand: z.string().trim().min(1).max(40),
    category: z.enum(categories),
    condition: z.enum(conditions),
    price_pence: z.number().int().min(100).max(2_000_000),
    location: z.string().trim().min(1).max(40),
    description: z.string().trim().max(2000).default(''),
    handedness: z.enum(handednessOptions).nullable().default(null),
    shaft_flex: z.enum(shaftFlexOptions).nullable().default(null),
    loft: z.number().min(1).max(90).multipleOf(0.5).nullable().default(null),
    // Chosen by the seller; when left out the server uses the usual parcel for the category.
    parcel_size: z.enum(parcelSizeIds).nullable().default(null),
  })
  .strict()
  .superRefine((listing, context) => {
    const club = isClub(listing.category);
    for (const detail of ['handedness', 'shaft_flex', 'loft'] as const)
      if (!club && listing[detail] !== null)
        context.addIssue({
          code: 'custom',
          path: [detail],
          message: 'Handedness, shaft flex and loft are only for clubs.',
        });
    if (club && listing.parcel_size === 'small')
      context.addIssue({ code: 'custom', path: ['parcel_size'], message: 'A small box is too small for a club.' });
  });

export type ListingInput = z.infer<typeof listingInput>;
export type ListingPhoto = { id: string; position: number };
export type Listing = Omit<ListingInput, 'category'> & {
  /** Includes categories no longer offered, which older listings still carry. */
  category: Category;
  id: string;
  seller_id: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
  listing_photos?: ListingPhoto[];
};

export const listingColumns =
  'id,seller_id,name,brand,category,condition,price_pence,location,description,handedness,shaft_flex,loft,parcel_size,status,created_at,updated_at,listing_photos(id,position)';
