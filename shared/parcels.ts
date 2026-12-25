import { z } from 'zod';

export * from './parcel-sizes.js';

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
