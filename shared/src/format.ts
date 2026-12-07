// Plain helpers without zod, so the web app can import them without loading the schema library.

/** Money is stored in minor units (pence, cents). One formatter for the shop, the API and emails. */
export const formatMoney = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);

/** 2000 basis points → "20%". */
export const formatVatRate = (bps: number) => `${bps / 100}%`;
