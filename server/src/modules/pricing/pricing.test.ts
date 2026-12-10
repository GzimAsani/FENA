import { describe, expect, it } from 'vitest';
import { AppError } from '../../lib/errors.js';
import {
  assertCouponUsable,
  priceOrder,
  unitPriceFor,
  unitPriceInclVat,
  type CouponCandidate,
  type PricingInput,
  type PricingLineInput,
} from './pricing.js';

const table: PricingLineInput = {
  productId: 'prd_001',
  productName: 'Oak Dining Table',
  category: 'furniture',
  unitPriceMinor: 49900,
  quantity: 1,
};
const headphones: PricingLineInput = {
  productId: 'prd_004',
  productName: 'Wireless Headphones',
  category: 'electronics',
  unitPriceMinor: 7999,
  quantity: 2,
};
const mug: PricingLineInput = {
  productId: 'prd_008',
  productName: 'Ceramic Mug',
  category: null,
  unitPriceMinor: 1299,
  quantity: 3,
};

const gbOrder = (overrides: Partial<PricingInput> = {}): PricingInput => ({
  currency: 'GBP',
  deliveryCountry: 'GB',
  lines: [table],
  coupon: null,
  ...overrides,
});

/** Totals must always equal the sum of their lines, and total = subtotal − discount + VAT. */
function expectConsistent(order: ReturnType<typeof priceOrder>) {
  const sum = (k: 'netMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') =>
    order.lines.reduce((a, l) => a + l[k], 0);
  expect(order.subtotalMinor).toBe(sum('netMinor'));
  expect(order.discountMinor).toBe(sum('discountMinor'));
  expect(order.vatMinor).toBe(sum('vatMinor'));
  expect(order.totalMinor).toBe(sum('totalMinor'));
  expect(order.totalMinor).toBe(order.subtotalMinor - order.discountMinor + order.vatMinor);
}

describe('priceOrder: VAT by delivery country', () => {
  it('applies 20% VAT for GB deliveries', () => {
    const order = priceOrder(gbOrder());
    expect(order.vatRateBps).toBe(2000);
    expect(order).toMatchObject({
      subtotalMinor: 49900,
      discountMinor: 0,
      vatMinor: 9980,
      totalMinor: 59880,
    });
    expectConsistent(order);
  });

  it('applies 23% VAT for IE deliveries', () => {
    const order = priceOrder(
      gbOrder({
        currency: 'EUR',
        deliveryCountry: 'IE',
        lines: [{ ...table, unitPriceMinor: 57900 }],
      }),
    );
    expect(order.vatRateBps).toBe(2300);
    expect(order).toMatchObject({ subtotalMinor: 57900, vatMinor: 13317, totalMinor: 71217 });
  });

  it('takes VAT from the delivery country, not the currency (IE customer paying in GBP)', () => {
    const order = priceOrder(gbOrder({ currency: 'GBP', deliveryCountry: 'IE' }));
    expect(order.currency).toBe('GBP');
    expect(order.vatRateBps).toBe(2300);
    expect(order.vatMinor).toBe(11477); // 49900 × 23%
  });

  it('applies VAT to each unit and multiplies by the quantity', () => {
    const order = priceOrder(gbOrder({ lines: [headphones] }));
    expect(order.lines[0]).toMatchObject({ netMinor: 15998, vatMinor: 3200, totalMinor: 19198 });
  });
});

describe('priceOrder: coupons', () => {
  const lines = [table, headphones, mug];

  it('applies a whole-order coupon (category null) to every line, including uncategorised ones', () => {
    const order = priceOrder(
      gbOrder({ lines, coupon: { code: 'WELCOME10', discountPercentage: 10, category: null } }),
    );
    expect(order.lines.map((l) => l.discountMinor)).toEqual([4990, 1600, 390]);
    expect(order.discountMinor).toBe(6980);
    expectConsistent(order);
  });

  it('applies a category coupon only to lines in that category', () => {
    const order = priceOrder(
      gbOrder({
        lines,
        coupon: { code: 'FURNITURE20', discountPercentage: 20, category: 'furniture' },
      }),
    );
    expect(order.lines.map((l) => l.discountMinor)).toEqual([9980, 0, 0]);
    expectConsistent(order);
  });

  it('applies the discount before VAT', () => {
    const order = priceOrder(
      gbOrder({ coupon: { code: 'X', discountPercentage: 20, category: null } }),
    );
    // net 49900 − 9980 discount = 39920 taxable → VAT 7984 (not 20% of 49900)
    expect(order.lines[0]).toMatchObject({
      discountMinor: 9980,
      vatMinor: 7984,
      totalMinor: 47904,
    });
  });

  it('handles a 100% coupon: nothing to pay and no VAT', () => {
    const order = priceOrder(
      gbOrder({ coupon: { code: 'FREE', discountPercentage: 100, category: null } }),
    );
    expect(order).toMatchObject({ discountMinor: 49900, vatMinor: 0, totalMinor: 0 });
  });
});

describe('priceOrder: rounding (half-up, per unit)', () => {
  const candle: PricingLineInput = {
    productId: 'prd_009',
    productName: 'Scented Candle',
    category: null,
    unitPriceMinor: 333,
    quantity: 1,
  };

  it('rounds VAT per unit', () => {
    const order = priceOrder(gbOrder({ lines: [candle] }));
    expect(order.lines[0]).toMatchObject({ vatMinor: 67, totalMinor: 400 }); // 66.6 → 67
  });

  it('rounds per unit, not per line: 3 candles cost 3 × £4.00', () => {
    const order = priceOrder(gbOrder({ lines: [{ ...candle, quantity: 3 }] }));
    // Per line it would be VAT round(199.8) = 200 and a total of £11.99.
    expect(order.lines[0]).toMatchObject({ netMinor: 999, vatMinor: 201, totalMinor: 1200 });
    expectConsistent(order);
  });

  it('rounds an exact half up (IE VAT on 50 = 11.5 → 12)', () => {
    const order = priceOrder(
      gbOrder({
        currency: 'EUR',
        deliveryCountry: 'IE',
        lines: [{ ...candle, unitPriceMinor: 50 }],
      }),
    );
    expect(order.vatMinor).toBe(12);
  });

  it('rounds the discount before calculating VAT on the remainder', () => {
    const order = priceOrder(
      gbOrder({ lines: [candle], coupon: { code: 'X', discountPercentage: 10, category: null } }),
    );
    // discount 33.3 → 33, taxable 300, VAT 60
    expect(order.lines[0]).toMatchObject({ discountMinor: 33, vatMinor: 60, totalMinor: 360 });
    expectConsistent(order);
  });

  it('rounds the discount per unit too', () => {
    const order = priceOrder(
      gbOrder({
        lines: [{ ...candle, quantity: 3 }],
        coupon: { code: 'X', discountPercentage: 10, category: null },
      }),
    );
    // Per unit: discount 33, VAT 60, total 360; × 3. (Per line: discount round(99.9) = 100.)
    expect(order.lines[0]).toMatchObject({ discountMinor: 99, vatMinor: 180, totalMinor: 1080 });
    expectConsistent(order);
  });
});

describe('priceOrder: invalid input', () => {
  it('rejects an empty order', () => {
    expect(() => priceOrder(gbOrder({ lines: [] }))).toThrow(
      expect.objectContaining({ code: 'ORDER_EMPTY' }),
    );
  });

  it('rejects non-positive or fractional quantities', () => {
    expect(() => priceOrder(gbOrder({ lines: [{ ...table, quantity: 0 }] }))).toThrow(RangeError);
    expect(() => priceOrder(gbOrder({ lines: [{ ...table, quantity: 1.5 }] }))).toThrow(RangeError);
  });
});

describe('unitPriceFor', () => {
  const hub = {
    id: 'prd_006',
    name: 'USB-C Hub',
    category: 'electronics' as const,
    priceGbpMinor: 2499,
    priceEurMinor: null,
  };

  it('returns the price in the requested currency', () => {
    expect(unitPriceFor(hub, 'GBP')).toBe(2499);
  });

  it('returns null when the product is not sold in that currency', () => {
    expect(unitPriceFor(hub, 'EUR')).toBeNull();
  });
});

describe('unitPriceInclVat (shop window price)', () => {
  it("adds the delivery country's VAT", () => {
    expect(unitPriceInclVat(1299, 'GB')).toBe(1559); // £12.99 + 20% = £15.588 → £15.59
    expect(unitPriceInclVat(1499, 'IE')).toBe(1844); // €14.99 + 23% = €18.4377 → €18.44
  });

  it('is exactly what one unit costs at checkout', () => {
    for (const deliveryCountry of ['GB', 'IE'] as const) {
      for (const unitPriceMinor of [333, 1299, 49900, 7999, 50]) {
        const order = priceOrder(
          gbOrder({ deliveryCountry, lines: [{ ...mug, unitPriceMinor, quantity: 1 }] }),
        );
        expect(unitPriceInclVat(unitPriceMinor, deliveryCountry)).toBe(order.totalMinor);
      }
    }
  });

  it('n units cost exactly n × the shop window price', () => {
    for (const deliveryCountry of ['GB', 'IE'] as const) {
      for (const unitPriceMinor of [333, 1299, 49900, 7999, 50]) {
        for (const quantity of [2, 3, 7]) {
          const order = priceOrder(
            gbOrder({ deliveryCountry, lines: [{ ...mug, unitPriceMinor, quantity }] }),
          );
          expect(order.totalMinor).toBe(
            quantity * unitPriceInclVat(unitPriceMinor, deliveryCountry),
          );
        }
      }
    }
  });
});

describe('assertCouponUsable', () => {
  const coupon = (overrides: Partial<CouponCandidate> = {}): CouponCandidate => ({
    code: 'FURNITURE20',
    discountPercentage: 20,
    category: 'furniture',
    expired: false,
    status: 'available',
    ...overrides,
  });
  const codeOf = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      return err instanceof AppError ? err.code : 'NOT_AN_APP_ERROR';
    }
    return 'NO_ERROR';
  };

  it('accepts an available, unexpired coupon that matches a line', () => {
    expect(codeOf(() => assertCouponUsable(coupon(), [table]))).toBe('NO_ERROR');
  });

  it('rejects an expired coupon', () => {
    expect(codeOf(() => assertCouponUsable(coupon({ expired: true }), [table]))).toBe(
      'COUPON_EXPIRED',
    );
  });

  it('rejects a coupon that is reserved by another order or already used', () => {
    expect(codeOf(() => assertCouponUsable(coupon({ status: 'reserved' }), [table]))).toBe(
      'COUPON_UNAVAILABLE',
    );
    expect(codeOf(() => assertCouponUsable(coupon({ status: 'used' }), [table]))).toBe(
      'COUPON_UNAVAILABLE',
    );
  });

  it('rejects a category coupon when no line is in that category', () => {
    expect(codeOf(() => assertCouponUsable(coupon(), [headphones, mug]))).toBe(
      'COUPON_NOT_APPLICABLE',
    );
  });

  it('accepts a whole-order coupon for uncategorised products', () => {
    expect(codeOf(() => assertCouponUsable(coupon({ category: null }), [mug]))).toBe('NO_ERROR');
  });
});
