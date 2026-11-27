import { z } from 'zod';

/**
 * Parcel sizes a seller chooses when listing. Each is a packed box size and weight, which the
 * shipping provider needs to price postage and pick services that can carry it. Golf clubs are
 * long: a boxed driver is just under 120cm, too long for lockers and most small-parcel services.
 */
export const parcelSizes = {
  club: {
    label: 'One club: iron, wedge, putter or hybrid',
    lengthCm: 105,
    widthCm: 15,
    heightCm: 10,
    weightKg: 2,
  },
  long: {
    label: 'One long club: driver or fairway wood',
    lengthCm: 120,
    widthCm: 15,
    heightCm: 10,
    weightKg: 2,
  },
  set: {
    label: 'Several clubs, or a bag',
    lengthCm: 125,
    widthCm: 30,
    heightCm: 25,
    weightKg: 12,
  },
} as const;

export type ParcelSize = keyof typeof parcelSizes;
export const parcelSizeIds = Object.keys(parcelSizes) as [ParcelSize, ...ParcelSize[]];

/** The usual parcel for a category, used when a seller has not chosen one. */
export function parcelForCategory(category: string): ParcelSize {
  if (category === 'Drivers' || category === 'Woods') return 'long';
  if (category === 'Bags & gear') return 'set';
  return 'club';
}

/** UK postcode, tidied to capitals with one space before the last three characters. */
export function tidyPostcode(value: string) {
  const compact = value.toUpperCase().replace(/\s+/g, '');
  return compact.length > 3 ? `${compact.slice(0, -3)} ${compact.slice(-3)}` : compact;
}
export const ukPostcode = /^[A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2}$/;

/** The seller's private sending address: shown on postage labels as where the parcel comes from. */
export const sendingAddressInput = z
  .object({
    name: z.string().trim().min(2).max(70),
    line1: z.string().trim().min(2).max(70),
    line2: z.string().trim().max(70).default(''),
    city: z.string().trim().min(2).max(40),
    postcode: z
      .string()
      .trim()
      .transform(tidyPostcode)
      .refine(value => ukPostcode.test(value), 'Enter a UK postcode, for example LS1 4AP.'),
    phone: z
      .string()
      .trim()
      .transform(value => value.replace(/[\s()-]/g, ''))
      .refine(value => value === '' || /^(\+44|0)[0-9]{9,10}$/.test(value), 'Enter a UK phone number.')
      .default(''),
  })
  .strict();
export type SendingAddress = z.infer<typeof sendingAddressInput>;
