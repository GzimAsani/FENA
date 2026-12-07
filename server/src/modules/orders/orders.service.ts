// Creating and reading orders.
import type {
  NotificationType,
  Order as OrderDto,
  OrderSummary,
  RefundReason,
  SimulatedOutcome,
} from '@fena/shared';
import { config } from '../../config.js';
import type { DbClient } from '../../db.js';
import { Prisma } from '../../generated/prisma/client.js';
import { notFound, unprocessable } from '../../lib/errors.js';
import { prepareOrder, type PrepareOrderInput } from './prepare-order.js';

/** Everything needed to render an order. */
const orderInclude = {
  customer: { select: { id: true, name: true, email: true } },
  lines: { orderBy: { productName: 'asc' } },
  paymentAttempts: { orderBy: { createdAt: 'asc' } },
  refund: true,
  notifications: { orderBy: { createdAt: 'asc' } },
  events: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;

type OrderWithDetails = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export const formatMoney = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);

/**
 * Creates an order inside the caller's transaction (see withIdempotency):
 * validate and price → reserve stock → reserve coupon → insert order, lines and first event.
 * Any failure throws, and the transaction rolls back every reservation made so far.
 */
export async function createOrder(
  tx: Prisma.TransactionClient,
  input: PrepareOrderInput,
  now = new Date(),
): Promise<OrderDto> {
  const { customer, coupon, priced, products } = await prepareOrder(tx, input);

  // 1. Reserve stock. Rows are locked in a fixed order (by product id) so that two orders with the
  //    same products cannot deadlock waiting for each other.
  const backordered = new Map<string, number>();
  const byProductId = [...priced.lines].sort((a, b) => a.productId.localeCompare(b.productId));
  for (const line of byProductId) {
    const product = products.get(line.productId)!;

    if (product.allowSellingWhenOutOfStock) {
      // Always succeeds; stock may go negative (= units on backorder). The returned value is the
      // stock after our decrement, read atomically, so the backorder count is exact.
      const { inStock } = await tx.product.update({
        where: { id: line.productId },
        data: { inStock: { decrement: line.quantity } },
        select: { inStock: true },
      });
      const availableBefore = Math.max(inStock + line.quantity, 0);
      backordered.set(line.productId, Math.max(line.quantity - availableBefore, 0));
    } else {
      // Conditional decrement: one atomic UPDATE … WHERE inStock >= quantity. If a concurrent
      // order took the stock first, Postgres re-checks the condition after waiting for it and
      // updates 0 rows.
      const { count } = await tx.product.updateMany({
        where: { id: line.productId, inStock: { gte: line.quantity } },
        data: { inStock: { decrement: line.quantity } },
      });
      if (count === 0) {
        throw unprocessable('INSUFFICIENT_STOCK', `${line.productName} is no longer in stock`, {
          productId: line.productId,
          requested: line.quantity,
        });
      }
      backordered.set(line.productId, 0);
    }
  }

  // 2. Reserve the coupon: same conditional-update idea, so one coupon cannot back two orders.
  if (coupon) {
    const { count } = await tx.discountCoupon.updateMany({
      where: { id: coupon.id, status: 'available', expired: false },
      data: { status: 'reserved' },
    });
    if (count === 0) {
      throw unprocessable('COUPON_UNAVAILABLE', `Coupon ${coupon.code} is no longer available`);
    }
  }

  // 3. Insert the order with snapshots of prices, VAT rate and coupon.
  const expiresAt = new Date(now.getTime() + config.ORDER_PAYMENT_TTL_SECONDS * 1000);
  const order = await tx.order.create({
    data: {
      customerId: customer.id,
      customerEmail: customer.email,
      currency: priced.currency,
      deliveryCountry: priced.deliveryCountry,
      vatRateBps: priced.vatRateBps,
      couponId: coupon?.id ?? null,
      couponCode: coupon?.code ?? null,
      couponPercentage: coupon?.discountPercentage ?? null,
      couponCategory: coupon?.category ?? null,
      subtotalMinor: priced.subtotalMinor,
      discountMinor: priced.discountMinor,
      vatMinor: priced.vatMinor,
      totalMinor: priced.totalMinor,
      expiresAt,
      createdAt: now,
      lines: {
        create: priced.lines.map((l) => ({
          productId: l.productId,
          productName: l.productName,
          productCategory: l.category,
          unitPriceMinor: l.unitPriceMinor,
          quantity: l.quantity,
          backorderedQuantity: backordered.get(l.productId) ?? 0,
          netMinor: l.netMinor,
          discountMinor: l.discountMinor,
          vatMinor: l.vatMinor,
          totalMinor: l.totalMinor,
        })),
      },
      events: {
        create: {
          type: 'order.created',
          message: `Order placed. ${formatMoney(priced.totalMinor, priced.currency)} to pay within ${minutes(config.ORDER_PAYMENT_TTL_SECONDS)}.`,
          createdAt: now,
        },
      },
    },
    include: orderInclude,
  });

  return toOrderDto(order);
}

export async function getOrder(db: DbClient, orderId: string): Promise<OrderDto> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: orderInclude });
  if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
  return toOrderDto(order);
}

export async function listCustomerOrders(
  db: DbClient,
  customerId: string,
): Promise<OrderSummary[]> {
  const customer = await db.customer.findUnique({
    where: { id: customerId },
    select: { id: true },
  });
  if (!customer) throw notFound('CUSTOMER_NOT_FOUND', 'Customer not found');

  const orders = await db.order.findMany({
    where: { customerId },
    orderBy: [{ createdAt: 'desc' }, { number: 'desc' }], // number breaks same-millisecond ties
    take: 50, // newest 50; pagination would come with real usage
    include: { lines: { select: { quantity: true } } },
  });
  return orders.map((o) => ({
    id: o.id,
    number: o.number,
    status: o.status,
    paymentStatus: o.paymentStatus,
    currency: o.currency,
    totalMinor: o.totalMinor,
    itemCount: o.lines.reduce((sum, l) => sum + l.quantity, 0),
    expiresAt: o.expiresAt.toISOString(),
    createdAt: o.createdAt.toISOString(),
  }));
}

const minutes = (seconds: number) =>
  seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toOrderDto(order: OrderWithDetails): OrderDto {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    paymentStatus: order.paymentStatus,
    customer: order.customer,
    currency: order.currency,
    deliveryCountry: order.deliveryCountry,
    vatRateBps: order.vatRateBps,
    coupon: order.couponCode
      ? {
          code: order.couponCode,
          discountPercentage: order.couponPercentage!,
          category: order.couponCategory,
        }
      : null,
    lines: order.lines.map((l) => ({
      productId: l.productId,
      productName: l.productName,
      category: l.productCategory,
      unitPriceMinor: l.unitPriceMinor,
      quantity: l.quantity,
      backorderedQuantity: l.backorderedQuantity,
      netMinor: l.netMinor,
      discountMinor: l.discountMinor,
      vatMinor: l.vatMinor,
      totalMinor: l.totalMinor,
    })),
    subtotalMinor: order.subtotalMinor,
    discountMinor: order.discountMinor,
    vatMinor: order.vatMinor,
    totalMinor: order.totalMinor,
    expiresAt: order.expiresAt.toISOString(),
    paidAt: iso(order.paidAt),
    expiredAt: iso(order.expiredAt),
    refundRequestedAt: iso(order.refundRequestedAt),
    refundedAt: iso(order.refundedAt),
    createdAt: order.createdAt.toISOString(),
    paymentAttempts: order.paymentAttempts.map((a) => ({
      id: a.id,
      status: a.status,
      simulatedOutcome: a.simulatedOutcome as SimulatedOutcome,
      amountMinor: a.amountMinor,
      currency: a.currency,
      failureReason: a.failureReason,
      createdAt: a.createdAt.toISOString(),
      completedAt: iso(a.completedAt),
    })),
    refund: order.refund && {
      id: order.refund.id,
      status: order.refund.status,
      reason: order.refund.reason as RefundReason,
      amountMinor: order.refund.amountMinor,
      currency: order.refund.currency,
      createdAt: order.refund.createdAt.toISOString(),
      completedAt: iso(order.refund.completedAt),
    },
    notifications: order.notifications.map((n) => ({
      type: n.type as NotificationType,
      status: n.status,
      attempts: n.attempts,
      sentAt: iso(n.sentAt),
    })),
    events: order.events.map((e) => ({
      type: e.type,
      message: e.message,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}
