import { describe, expect, it } from 'vitest';
import { bpsOf, mulDivRoundHalfUp, percentOf } from './money.js';

describe('mulDivRoundHalfUp', () => {
  it('rounds below half down and from half up', () => {
    expect(mulDivRoundHalfUp(333, 2000, 10_000)).toBe(67); // 66.6 → 67
    expect(mulDivRoundHalfUp(332, 2000, 10_000)).toBe(66); // 66.4 → 66
    expect(mulDivRoundHalfUp(50, 2300, 10_000)).toBe(12); // 11.5 → 12 (exact half)
    expect(mulDivRoundHalfUp(5, 10, 100)).toBe(1); // 0.5 → 1 (exact half)
  });

  it('is exact where floating point is not', () => {
    // 1.005 * 100 in floats is 100.49999…, which would round the wrong way.
    expect(mulDivRoundHalfUp(1005, 1, 10)).toBe(101); // 100.5 → 101
  });

  it('rejects negative, fractional and unsafe inputs', () => {
    expect(() => mulDivRoundHalfUp(-1, 1, 1)).toThrow(RangeError);
    expect(() => mulDivRoundHalfUp(1.5, 1, 1)).toThrow(RangeError);
    expect(() => mulDivRoundHalfUp(1, 1, 0)).toThrow(RangeError);
    expect(() => mulDivRoundHalfUp(Number.MAX_SAFE_INTEGER, 10_000, 10_000)).toThrow(RangeError);
  });
});

describe('percentOf / bpsOf', () => {
  it('computes whole-percent discounts and basis-point VAT', () => {
    expect(percentOf(49900, 20)).toBe(9980);
    expect(percentOf(1000, 100)).toBe(1000);
    expect(percentOf(1000, 0)).toBe(0);
    expect(bpsOf(10000, 2000)).toBe(2000);
    expect(bpsOf(10000, 2300)).toBe(2300);
  });
});
