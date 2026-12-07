import type { Country, CustomerCoupon, PaymentStatus, ProductCategory } from '@fena/shared';

export { formatMoney, formatVatRate } from '@fena/shared';

export const countryName: Record<Country, string> = { GB: 'United Kingdom', IE: 'Ireland' };

export const categoryLabel = (category: ProductCategory | null) =>
  category === null ? 'Other' : category[0]!.toUpperCase() + category.slice(1);

/** "10% off everything" / "20% off furniture". */
export const describeDiscount = (coupon: {
  discountPercentage: number;
  category: ProductCategory | null;
}) => `${coupon.discountPercentage}% off ${coupon.category ?? 'everything'}`;

/** Why a coupon cannot be used right now, or null when it can. */
export function couponUnavailableReason(coupon: CustomerCoupon): string | null {
  if (coupon.expired) return 'expired';
  if (coupon.status === 'used') return 'already used';
  if (coupon.status === 'reserved') return 'held by an unpaid order';
  return null;
}

export const formatTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' }).format(new Date(iso));

export const formatDateTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

export const paymentStatusLabel: Record<PaymentStatus, { label: string; color: string }> = {
  pending: { label: 'Awaiting payment', color: 'yellow' },
  paid: { label: 'Paid', color: 'teal' },
  expired: { label: 'Expired', color: 'gray' },
  refund_pending: { label: 'Refund pending', color: 'blue' },
  refunded: { label: 'Refunded', color: 'grape' },
};
