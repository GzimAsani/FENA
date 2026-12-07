// API contract shared by server and web: one zod schema gives runtime validation (server),
// TypeScript types (both sides) and the OpenAPI docs (/docs).
import { z } from 'zod';

// ------------------------------------------------------------------ enums

export const Currency = z.enum(['GBP', 'EUR']);
export type Currency = z.infer<typeof Currency>;

export const Country = z.enum(['GB', 'IE']);
export type Country = z.infer<typeof Country>;

export const ProductCategory = z.enum(['furniture', 'electronics']);
export type ProductCategory = z.infer<typeof ProductCategory>;

export const PaymentStatus = z.enum([
  'pending',
  'paid',
  'expired',
  'cancelled', // by the customer, before paying
  'refund_pending',
  'refunded',
]);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

export const OrderStatus = z.enum(['awaiting_payment', 'confirmed', 'cancelled', 'refunded']);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const CouponStatus = z.enum(['available', 'reserved', 'used']);
export type CouponStatus = z.infer<typeof CouponStatus>;

// ------------------------------------------------------------------ shared pieces

/** Emails are matched case-insensitively: trimmed and lower-cased before validation. */
export const Email = z.string().trim().toLowerCase().pipe(z.email());

/** Coupon codes are case-insensitive: "welcome10" and "WELCOME10" are the same coupon. */
export const CouponCode = z.string().trim().toUpperCase().min(1).max(64);

/** Every error response has the same shape, so clients handle errors in one place. */
export const ErrorResponse = z.object({
  error: z.object({
    code: z.string().describe('Stable machine-readable code, e.g. COUPON_EXPIRED'),
    message: z.string().describe('Human-readable explanation'),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

// ------------------------------------------------------------------ formatting

/** Money is stored in minor units (pence, cents). One formatter for the shop, the API and emails. */
export const formatMoney = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);

/** 2000 basis points → "20%". */
export const formatVatRate = (bps: number) => `${bps / 100}%`;

// ------------------------------------------------------------------ customers

export const IdentifyRequest = z.object({ email: Email });
export type IdentifyRequest = z.infer<typeof IdentifyRequest>;

export const CustomerCoupon = z.object({
  code: z.string(),
  discountPercentage: z.number().int(),
  category: ProductCategory.nullable(),
  expired: z.boolean(),
  status: CouponStatus,
});
export type CustomerCoupon = z.infer<typeof CustomerCoupon>;

export const CustomerProfile = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  deliveryCountry: Country,
  orderCurrency: Currency,
  vatRateBps: z
    .number()
    .int()
    .describe('VAT rate of the delivery country in basis points (2000 = 20%)'),
  coupons: z.array(CustomerCoupon),
});
export type CustomerProfile = z.infer<typeof CustomerProfile>;

// ------------------------------------------------------------------ products

export const ProductAvailability = z.enum([
  'in_stock',
  'backorder', // out of stock, but can still be ordered
  'out_of_stock',
  'not_sold_in_currency',
]);
export type ProductAvailability = z.infer<typeof ProductAvailability>;

export const ProductsQuery = z.object({
  currency: Currency,
  deliveryCountry: Country.optional().describe(
    "When given, each product also gets its price including this country's VAT",
  ),
});

export const Product = z.object({
  id: z.string(),
  name: z.string(),
  shortDescription: z.string(),
  category: ProductCategory.nullable(),
  currency: Currency,
  unitPriceMinor: z
    .number()
    .int()
    .nullable()
    .describe('Excl. VAT; null when not sold in this currency'),
  unitPriceInclVatMinor: z
    .number()
    .int()
    .nullable()
    .describe(
      'One unit including the VAT of `deliveryCountry`, exactly what a single unit costs at ' +
        'checkout; null without `deliveryCountry` or a price in this currency',
    ),
  inStock: z.number().int().describe('Units available now (never negative)'),
  backorderAllowed: z
    .boolean()
    .describe('More than inStock can be ordered; the extra units ship later'),
  availability: ProductAvailability,
});
export type Product = z.infer<typeof Product>;

export const ProductsResponse = z.object({ products: z.array(Product) });
export type ProductsResponse = z.infer<typeof ProductsResponse>;

// ------------------------------------------------------------------ quote

export const MAX_QUANTITY_PER_PRODUCT = 99;

export const CartItem = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_PRODUCT),
});

export const QuoteRequest = z.object({
  email: Email,
  items: z.array(CartItem).min(1).max(50),
  couponCode: CouponCode.optional(),
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const AppliedCoupon = z.object({
  code: z.string(),
  discountPercentage: z.number().int(),
  category: ProductCategory.nullable(),
});

export const PricedLine = z.object({
  productId: z.string(),
  productName: z.string(),
  category: ProductCategory.nullable(),
  unitPriceMinor: z.number().int(),
  quantity: z.number().int(),
  backorderedQuantity: z.number().int().describe('Units that will ship later (backorder)'),
  netMinor: z.number().int(),
  discountMinor: z.number().int(),
  vatMinor: z.number().int(),
  totalMinor: z.number().int(),
});
export type PricedLine = z.infer<typeof PricedLine>;

export const QuoteResponse = z.object({
  currency: Currency,
  deliveryCountry: Country,
  vatRateBps: z.number().int(),
  coupon: AppliedCoupon.nullable(),
  lines: z.array(PricedLine),
  subtotalMinor: z.number().int().describe('Sum of line net amounts, before discount'),
  discountMinor: z.number().int(),
  vatMinor: z.number().int(),
  totalMinor: z.number().int().describe('Amount payable'),
});
export type QuoteResponse = z.infer<typeof QuoteResponse>;

// ------------------------------------------------------------------ orders

/** Creating an order takes exactly what a quote takes. */
export const CreateOrderRequest = QuoteRequest;
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

/** Client-generated unique key per checkout attempt; retries reuse it (see docs/ASSUMPTIONS.md). */
export const IdempotencyHeaders = z.looseObject({
  'idempotency-key': z
    .string()
    .min(8)
    .max(128)
    .describe('Unique per checkout attempt (e.g. a UUID). Retries must reuse the same key.'),
});

export const OrderIdParams = z.object({ orderId: z.uuid() });
export const CustomerIdParams = z.object({ customerId: z.string().min(1) });

export const OrderEvent = z.object({
  type: z.string(),
  message: z.string(),
  createdAt: z.iso.datetime(),
});
export type OrderEvent = z.infer<typeof OrderEvent>;

// ------------------------------------------------------------------ payments

export const PaymentAttemptStatus = z.enum(['processing', 'succeeded', 'failed']);
export type PaymentAttemptStatus = z.infer<typeof PaymentAttemptStatus>;

/** The demo has no real card form: the customer chooses what the mock provider will answer. */
export const SimulatedOutcome = z.enum(['success', 'failure']);
export type SimulatedOutcome = z.infer<typeof SimulatedOutcome>;

export const StartPaymentRequest = z.object({ simulate: SimulatedOutcome });
export type StartPaymentRequest = z.infer<typeof StartPaymentRequest>;

export const PaymentAttempt = z.object({
  id: z.uuid(),
  status: PaymentAttemptStatus,
  simulatedOutcome: SimulatedOutcome,
  amountMinor: z.number().int(),
  currency: Currency,
  failureReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type PaymentAttempt = z.infer<typeof PaymentAttempt>;

export const RefundStatus = z.enum(['pending', 'succeeded', 'failed']);
export type RefundStatus = z.infer<typeof RefundStatus>;

export const RefundReason = z.enum(['customer_request', 'late_payment_after_expiry']);
export type RefundReason = z.infer<typeof RefundReason>;

export const Refund = z.object({
  id: z.uuid(),
  status: RefundStatus,
  reason: RefundReason,
  amountMinor: z.number().int(),
  currency: Currency,
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type Refund = z.infer<typeof Refund>;

// ------------------------------------------------------------------ notifications

export const NotificationType = z.enum(['order_confirmation']);
export type NotificationType = z.infer<typeof NotificationType>;

export const NotificationStatus = z.enum(['pending', 'sent', 'failed']);
export type NotificationStatus = z.infer<typeof NotificationStatus>;

/** Customer emails about the order. Errors stay internal (logs, Bull Board). */
export const Notification = z.object({
  type: NotificationType,
  status: NotificationStatus,
  attempts: z.number().int().describe('Send attempts so far (retries included)'),
  sentAt: z.iso.datetime().nullable(),
});
export type Notification = z.infer<typeof Notification>;

export const Order = z.object({
  id: z.uuid(),
  number: z.number().int().describe('Human-friendly order number'),
  status: OrderStatus,
  paymentStatus: PaymentStatus,
  customer: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  currency: Currency,
  deliveryCountry: Country,
  vatRateBps: z.number().int(),
  coupon: AppliedCoupon.nullable(),
  lines: z.array(PricedLine),
  subtotalMinor: z.number().int(),
  discountMinor: z.number().int(),
  vatMinor: z.number().int(),
  totalMinor: z.number().int(),
  expiresAt: z.iso.datetime().describe('Unpaid orders expire at this time'),
  paidAt: z.iso.datetime().nullable(),
  expiredAt: z.iso.datetime().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  refundRequestedAt: z.iso.datetime().nullable(),
  refundedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  paymentAttempts: z.array(PaymentAttempt).describe('Oldest first'),
  refund: Refund.nullable(),
  notifications: z.array(Notification),
  events: z.array(OrderEvent).describe('Timeline, oldest first'),
});
export type Order = z.infer<typeof Order>;

export const OrderSummary = Order.pick({
  id: true,
  number: true,
  status: true,
  paymentStatus: true,
  currency: true,
  totalMinor: true,
  expiresAt: true,
  createdAt: true,
}).extend({ itemCount: z.number().int() });
export type OrderSummary = z.infer<typeof OrderSummary>;

export const OrderListResponse = z.object({ orders: z.array(OrderSummary) });
export type OrderListResponse = z.infer<typeof OrderListResponse>;
