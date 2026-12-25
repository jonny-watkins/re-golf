// The choices and limits for a listing. Kept apart from the validation in listings.ts so the
// browser can use them without loading the validation library.
// What may be listed (plan Decision "What may be listed"): golf clubs, golf balls and small accessories.
export const clubCategories = ['Drivers', 'Irons', 'Putters', 'Wedges', 'Woods'] as const;
export const categories = [...clubCategories, 'Balls', 'Accessories'] as const;
// No longer offered. Listings made before the change keep it, so it can still be read and shown.
export const retiredCategories = ['Bags & gear'] as const;
export type Category = (typeof categories)[number] | (typeof retiredCategories)[number];
/** Handedness, shaft flex, loft and club-sized parcels apply to clubs only. */
export const isClub = (category: string) => (clubCategories as readonly string[]).includes(category);
export const conditions = ['New', 'Very good', 'Good', 'Well played'] as const;
export const handednessOptions = ['Right', 'Left', 'Ambidextrous'] as const;
export const shaftFlexOptions = ['Ladies', 'Senior', 'Regular', 'Stiff', 'Extra stiff', 'Uniflex'] as const;
export const maxPhotos = 6;
export const maxPhotoBytes = 8 * 1024 * 1024;
