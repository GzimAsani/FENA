// Business limits shared by the API's validation and the web app's cart (no zod here).

/** Per product and order; a sanity limit (docs/ASSUMPTIONS.md #8). */
export const MAX_QUANTITY_PER_PRODUCT = 99;
