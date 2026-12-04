// Integer money helpers. All amounts are minor units (pence / cents); floats never touch money.

/**
 * Returns round(value × numerator / denominator), rounding halves up, using integer arithmetic only.
 * round-half-up(x) = floor(x + 0.5) = floor((2·value·numerator + denominator) / (2·denominator))
 * The inputs must be non-negative integers, and the intermediate product has to stay below 2^53
 * (amounts here are at most ~10^9 minor units × 10^4, so there is ample headroom).
 */
export function mulDivRoundHalfUp(value: number, numerator: number, denominator: number): number {
  for (const n of [value, numerator, denominator]) {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new RangeError(`Expected a non-negative safe integer, got ${n}`);
    }
  }
  if (denominator === 0) throw new RangeError('Denominator must be greater than zero');

  const scaled = 2 * value * numerator;
  if (!Number.isSafeInteger(scaled + denominator)) {
    throw new RangeError('Amount too large for safe integer arithmetic');
  }
  return Math.floor((scaled + denominator) / (2 * denominator));
}

/** Percentage of an amount, e.g. a 15% discount. `percent` is a whole number 0–100. */
export const percentOf = (amountMinor: number, percent: number) =>
  mulDivRoundHalfUp(amountMinor, percent, 100);

/** Basis-point rate of an amount, e.g. VAT at 2300 bps = 23%. */
export const bpsOf = (amountMinor: number, bps: number) =>
  mulDivRoundHalfUp(amountMinor, bps, 10_000);
