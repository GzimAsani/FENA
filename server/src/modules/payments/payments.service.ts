// Starting a payment. The result arrives later, by webhook (see webhook-handler.ts).
import { formatMoney, type Order as OrderDto, type SimulatedOutcome } from '@fena/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { conflict, notFound } from '../../lib/errors.js';
import { addOutboxEvent } from '../../outbox/outbox.js';
import { getOrder } from '../orders/orders.service.js';

/**
 * Creates a payment attempt and asks the provider to charge (through the outbox), inside the
 * caller's transaction (see withIdempotency). Rules:
 *  - only an order waiting for payment can be paid (409 ORDER_NOT_PAYABLE);
 *  - not after its payment window, even if the expiry sweeper has not run yet (409 ORDER_EXPIRED);
 *  - one attempt at a time, so a customer can never be charged twice (409 PAYMENT_IN_PROGRESS).
 */
export async function startPayment(
  tx: Prisma.TransactionClient,
  orderId: string,
  simulate: SimulatedOutcome,
  now = new Date(),
): Promise<OrderDto> {
  // Lock the order row until this transaction ends. Two "Pay" requests for the same order (two
  // tabs, different idempotency keys) queue up here, so the second one sees the first's attempt.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  if (locked.length === 0) throw notFound('ORDER_NOT_FOUND', 'Order not found');

  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      paymentStatus: true,
      expiresAt: true,
      totalMinor: true,
      currency: true,
      paymentAttempts: { where: { status: 'processing' }, select: { id: true } },
    },
  });

  if (order.paymentStatus !== 'pending') {
    throw conflict('ORDER_NOT_PAYABLE', `This order cannot be paid: it is ${order.paymentStatus}`, {
      paymentStatus: order.paymentStatus,
    });
  }
  if (order.expiresAt <= now) {
    throw conflict('ORDER_EXPIRED', 'The payment window for this order has closed', {
      expiresAt: order.expiresAt.toISOString(),
    });
  }
  const inProgress = order.paymentAttempts[0];
  if (inProgress) {
    throw conflict('PAYMENT_IN_PROGRESS', 'A payment for this order is already being processed', {
      paymentAttemptId: inProgress.id,
    });
  }

  const attempt = await tx.paymentAttempt.create({
    data: {
      orderId,
      simulatedOutcome: simulate,
      amountMinor: order.totalMinor,
      currency: order.currency,
      createdAt: now,
    },
  });
  await tx.orderEvent.create({
    data: {
      orderId,
      type: 'payment.started',
      message: `Payment of ${formatMoney(order.totalMinor, order.currency)} started.`,
      data: { paymentAttemptId: attempt.id },
      createdAt: now,
    },
  });
  await addOutboxEvent(tx, {
    type: 'payment.requested',
    aggregateId: orderId,
    payload: {
      paymentAttemptId: attempt.id,
      orderId,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      simulate,
    },
  });

  return getOrder(tx, orderId);
}
