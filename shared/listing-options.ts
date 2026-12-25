// The choices and limits for a listing. Kept apart from the validation in listings.ts so the
// browser can use them without loading the validation library.
export const categories = ['Drivers', 'Irons', 'Putters', 'Wedges', 'Woods', 'Bags & gear'] as const;
export const conditions = ['New', 'Very good', 'Good', 'Well played'] as const;
export const handednessOptions = ['Right', 'Left', 'Ambidextrous'] as const;
export const shaftFlexOptions = ['Ladies', 'Senior', 'Regular', 'Stiff', 'Extra stiff', 'Uniflex'] as const;
export const maxPhotos = 6;
export const maxPhotoBytes = 8 * 1024 * 1024;
