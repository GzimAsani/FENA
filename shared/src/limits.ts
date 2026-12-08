// Business limits shared by the API's validation, the server's checks, the web app's cart and the
// tests (no zod here). Both are sanity limits to confirm with the PM (docs/ASSUMPTIONS.md #8):
// changing one here changes it everywhere.

/** Units of one product per order. */
export const MAX_QUANTITY_PER_PRODUCT = 99;

/** Items in one order request (the web cart sends one per product). */
export const MAX_PRODUCTS_PER_ORDER = 50;
