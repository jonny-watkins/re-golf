// Parcel sizes, kept apart from the address validation in parcels.ts so the browser can use them
// without loading the validation library.

/**
 * Parcel sizes a seller chooses when listing. Each is a packed box size and weight, which the
 * shipping provider needs to price postage and pick services that can carry it. Golf clubs are
 * long: a boxed driver is just under 120cm, too long for lockers and most small-parcel services.
 */
export const parcelSizes = {
  small: {
    label: 'Small box: golf balls or accessories',
    lengthCm: 30,
    widthCm: 20,
    heightCm: 15,
    weightKg: 2,
  },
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
    label: 'Several clubs, or a large box',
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
  if (category === 'Balls' || category === 'Accessories') return 'small';
  // No longer offered, but older listings still carry it.
  if (category === 'Bags & gear') return 'set';
  return 'club';
}
