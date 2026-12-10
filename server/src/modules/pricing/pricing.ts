// Pricing engine: pure functions with no I/O, so every rule is unit-testable and the quote endpoint
// and order creation are guaranteed to produce the same numbers. See docs/ASSUMPTIONS.md (#10–#16).
import type { Country, Currency, ProductCategory } from '@fena/shared';
import { unprocessable } from '../../lib/errors.js';
import { bpsOf, percentOf } from './money.js';

/** Standard VAT rates in basis points (1 bps = 0.01%). Assumption #10. */
export const VAT_RATES_BPS: Readonly<Record<Country, number>> = { GB: 2000, IE: 2300 };

export const vatRateFor = (country: Country): number => VAT_RATES_BPS[country];

/**
 * Discount and VAT for ONE unit, each rounded half-up to a whole penny/cent (assumptions #11, #12).
 * A line is this times the quantity, so n units always cost exactly n × the unit price, in the shop
 * window, the cart and the order alike.
 */
function unitAmounts(unitPriceMinor: number, discountPercentage: number, vatRateBps: number) {
  const discountMinor = percentOf(unitPriceMinor, discountPercentage);
  const vatMinor = bpsOf(unitPriceMinor - discountMinor, vatRateBps);
  return { discountMinor, vatMinor };
}

/** What one unit costs including VAT, for the shop window: exactly what it costs at checkout. */
export const unitPriceInclVat = (unitPriceMinor: number, country: Country): number =>
  unitPriceMinor + unitAmounts(unitPriceMinor, 0, vatRateFor(country)).vatMinor;

export interface PricedProduct {
  id: string;
  name: string;
  category: ProductCategory | null;
  priceGbpMinor: number | null;
  priceEurMinor: number | null;
}

/** Price excl. VAT in the given currency, or null when the product is not sold in it. Assumption #4. */
export function unitPriceFor(product: PricedProduct, currency: Currency): number | null {
  return currency === 'GBP' ? product.priceGbpMinor : product.priceEurMinor;
}

export interface CouponInput {
  code: string;
  discountPercentage: number;
  category: ProductCategory | null;
}

export interface PricingLineInput {
  productId: string;
  productName: string;
  category: ProductCategory | null;
  unitPriceMinor: number;
  quantity: number;
}

/** Generic over the line type: extra fields on the input lines (e.g. backorderedQuantity) are kept. */
export interface PricingInput<L extends PricingLineInput = PricingLineInput> {
  currency: Currency;
  deliveryCountry: Country;
  lines: L[];
  coupon: CouponInput | null;
}

export type PricedLine<L extends PricingLineInput = PricingLineInput> = L & {
  netMinor: number; // unit × quantity
  discountMinor: number;
  vatMinor: number;
  totalMinor: number; // net − discount + VAT
};

export interface PricedOrder<L extends PricingLineInput = PricingLineInput> {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  coupon: CouponInput | null;
  lines: PricedLine<L>[];
  subtotalMinor: number; // Σ net, before discount
  discountMinor: number;
  vatMinor: number;
  totalMinor: number; // amount payable
}

/** Does a coupon discount this line? Category coupons only match their category; null matches all. */
export const couponAppliesToLine = (
  coupon: CouponInput,
  line: { category: ProductCategory | null },
) => coupon.category === null || coupon.category === line.category;

/**
 * Calculates every line and the order totals (assumptions #11, #12). Per unit, then × quantity:
 *   discount = round(unit × pct) → taxable = unit − discount → vat = round(taxable × rate)
 *   line: net = unit × qty, discount × qty, vat × qty, total = (taxable + vat) × qty
 * Rounding per unit (not per line) keeps n × the shown unit price equal to the line total.
 * Order totals are sums of line values, so the lines always add up to the order total exactly.
 */
export function priceOrder<L extends PricingLineInput>(input: PricingInput<L>): PricedOrder<L> {
  if (input.lines.length === 0)
    throw unprocessable('ORDER_EMPTY', 'An order needs at least one product');

  const vatRateBps = vatRateFor(input.deliveryCountry);
  const { coupon } = input;

  const lines = input.lines.map((line): PricedLine<L> => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError(`Invalid quantity ${line.quantity} for ${line.productId}`);
    }
    const percentage = coupon && couponAppliesToLine(coupon, line) ? coupon.discountPercentage : 0;
    const unit = unitAmounts(line.unitPriceMinor, percentage, vatRateBps);
    const netMinor = line.unitPriceMinor * line.quantity;
    const discountMinor = unit.discountMinor * line.quantity;
    const vatMinor = unit.vatMinor * line.quantity;
    return {
      ...line,
      netMinor,
      discountMinor,
      vatMinor,
      totalMinor: netMinor - discountMinor + vatMinor,
    };
  });

  const sum = (pick: (l: PricedLine<L>) => number) => lines.reduce((acc, l) => acc + pick(l), 0);

  return {
    currency: input.currency,
    deliveryCountry: input.deliveryCountry,
    vatRateBps,
    coupon,
    lines,
    subtotalMinor: sum((l) => l.netMinor),
    discountMinor: sum((l) => l.discountMinor),
    vatMinor: sum((l) => l.vatMinor),
    totalMinor: sum((l) => l.totalMinor),
  };
}

export interface CouponCandidate extends CouponInput {
  expired: boolean;
  status: 'available' | 'reserved' | 'used';
}

/**
 * Business checks for applying a coupon to a cart (assumptions #13–#16). Ownership is checked by the
 * caller, which only looks up coupons belonging to the ordering customer.
 */
export function assertCouponUsable(
  coupon: CouponCandidate,
  lines: ReadonlyArray<{ category: ProductCategory | null }>,
): void {
  if (coupon.expired) {
    throw unprocessable('COUPON_EXPIRED', `Coupon ${coupon.code} has expired`);
  }
  if (coupon.status !== 'available') {
    throw unprocessable(
      'COUPON_UNAVAILABLE',
      coupon.status === 'used'
        ? `Coupon ${coupon.code} has already been used`
        : `Coupon ${coupon.code} is held by another unpaid order`,
    );
  }
  if (!lines.some((line) => couponAppliesToLine(coupon, line))) {
    throw unprocessable(
      'COUPON_NOT_APPLICABLE',
      `Coupon ${coupon.code} only applies to ${coupon.category} products, and there are none in this order`,
      { category: coupon.category },
    );
  }
}
