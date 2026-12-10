// Cancelling an unpaid order: the customer changed their mind, so the stock and the coupon go back
// at once instead of after the 10-minute payment window. See docs/ASSUMPTIONS.md #27.
import type { Order as OrderDto } from '@fena/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { conflict, notFound } from '../../lib/errors.js';
import { getOrder } from './orders.service.js';
import { releaseReservations } from './release.js';

/**
 * Runs inside the caller's transaction (see withIdempotency).
 *
 * The order row is locked first, exactly like starting a payment, so "Cancel" and "Pay" cannot
 * overlap: whichever comes first wins and the other gets a 409. The expiry job's conditional
 * update waits for the lock and then finds the order no longer pending, so an order is released
 * once, however these three meet.
 */
export async function cancelOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
  now = new Date(),
): Promise<OrderDto> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  if (locked.length === 0) throw notFound('ORDER_NOT_FOUND', 'Order not found');

  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      paymentStatus: true,
      paymentAttempts: { where: { status: 'processing' }, select: { id: true } },
    },
  });
  if (order.paymentStatus !== 'pending') {
    throw conflict(
      'ORDER_NOT_CANCELLABLE',
      `Only orders awaiting payment can be cancelled; this order is ${order.paymentStatus}`,
      { paymentStatus: order.paymentStatus },
    );
  }
  // Money may already be moving: cancelling now could leave a charge without an order.
  const inProgress = order.paymentAttempts[0];
  if (inProgress) {
    throw conflict(
      'PAYMENT_IN_PROGRESS',
      'A payment for this order is being processed. Wait for its result before cancelling.',
      { paymentAttemptId: inProgress.id },
    );
  }

  await tx.order.update({
    where: { id: orderId },
    data: { paymentStatus: 'cancelled', status: 'cancelled', cancelledAt: now },
  });
  await releaseReservations(tx, orderId);
  await tx.orderEvent.create({
    data: {
      orderId,
      type: 'order.cancelled',
      message: 'Cancelled by the customer. The reserved items and coupon were released.',
      createdAt: now,
    },
  });

  return getOrder(tx, orderId);
}
