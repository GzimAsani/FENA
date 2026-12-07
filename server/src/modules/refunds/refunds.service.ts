// Customer refunds: full refunds of paid orders, processed asynchronously by the payment provider.
// The provider's confirmation arrives by webhook (payments/webhook-handler.ts, "refund.succeeded").
import { formatMoney, type Order as OrderDto } from '@fena/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { conflict, notFound } from '../../lib/errors.js';
import { addOutboxEvent } from '../../outbox/outbox.js';
import { getOrder } from '../orders/orders.service.js';

/**
 * Requests a full refund inside the caller's transaction (see withIdempotency).
 * See docs/ASSUMPTIONS.md: full refunds only (#23), items are not restocked (#9), the coupon is not
 * given back (#16), and the completed/abandoned counters do not change (#22).
 */
export async function requestRefund(
  tx: Prisma.TransactionClient,
  orderId: string,
  now = new Date(),
): Promise<OrderDto> {
  // The conditional update is the guard: of two refund requests at the same moment, only the first
  // finds the order still "paid"; the second updates 0 rows and gets a 409.
  const { count } = await tx.order.updateMany({
    where: { id: orderId, paymentStatus: 'paid' },
    data: { paymentStatus: 'refund_pending', refundRequestedAt: now },
  });

  if (count === 0) {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { paymentStatus: true },
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (order.paymentStatus === 'refund_pending' || order.paymentStatus === 'refunded') {
      throw conflict('REFUND_ALREADY_REQUESTED', 'A refund for this order was already requested', {
        paymentStatus: order.paymentStatus,
      });
    }
    throw conflict(
      'ORDER_NOT_REFUNDABLE',
      `Only paid orders can be refunded; this order is ${order.paymentStatus}`,
      { paymentStatus: order.paymentStatus },
    );
  }

  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { totalMinor: true, currency: true },
  });
  const refund = await tx.refund.create({
    data: {
      orderId,
      amountMinor: order.totalMinor, // full refunds only
      currency: order.currency,
      reason: 'customer_request',
      createdAt: now,
    },
  });
  await tx.orderEvent.create({
    data: {
      orderId,
      type: 'refund.requested',
      message: `Refund of ${formatMoney(refund.amountMinor, refund.currency)} requested.`,
      data: { refundId: refund.id },
      createdAt: now,
    },
  });
  await addOutboxEvent(tx, {
    type: 'refund.requested',
    aggregateId: orderId,
    payload: {
      refundId: refund.id,
      orderId,
      amountMinor: refund.amountMinor,
      currency: refund.currency,
    },
  });

  return getOrder(tx, orderId);
}
