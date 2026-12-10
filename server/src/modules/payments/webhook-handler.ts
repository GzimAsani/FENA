// Applying a (verified) provider webhook to our data. Called by webhooks.routes.ts after the
// signature check.
import { formatMoney } from '@fena/shared';
import type { prisma as PrismaClientInstance } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { unprocessable } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/idempotency.js';
import { addOutboxEvent } from '../../outbox/outbox.js';
import { ORDER_CONFIRMATION } from '../notifications/notifications.service.js';
import type { ProviderEvent } from './provider-events.js';

type Db = typeof PrismaClientInstance;
type Tx = Prisma.TransactionClient;
type EventOf<T extends ProviderEvent['type']> = Extract<ProviderEvent, { type: T }>;

/**
 * Processes each provider event at most once (inbox pattern). Providers deliver "at least once":
 * the same event can arrive twice (a retry after a timeout, or two deliveries at the same moment).
 *
 * The event id is inserted first, in the same transaction as the changes it causes. A second
 * delivery either finds the id already committed, or waits on it until the first commits; both
 * then fail the insert and are answered "duplicate" without changing anything. If processing
 * fails, the whole transaction (event id included) rolls back and the provider's retry runs it again.
 */
export async function processProviderEvent(
  db: Db,
  event: ProviderEvent,
  now = new Date(),
): Promise<{ duplicate: boolean }> {
  try {
    await db.$transaction(async (tx) => {
      await tx.processedWebhookEvent.create({
        data: { eventId: event.id, type: event.type, processedAt: now },
      });
      switch (event.type) {
        case 'charge.succeeded':
          return onChargeSucceeded(tx, event, now);
        case 'charge.failed':
          return onChargeFailed(tx, event, now);
        case 'refund.succeeded':
          return onRefundSucceeded(tx, event, now);
      }
    });
    return { duplicate: false };
  } catch (err) {
    // Only a duplicate if it was *our* insert that clashed; any other unique error is a real failure.
    if (isUniqueViolation(err)) {
      const seen = await db.processedWebhookEvent.findUnique({ where: { eventId: event.id } });
      if (seen) return { duplicate: true };
    }
    throw err;
  }
}

/** The attempt must exist and match what the provider says, or we refuse the event. */
async function findAttempt(tx: Tx, data: EventOf<'charge.succeeded'>['data']) {
  const attempt = await tx.paymentAttempt.findUnique({ where: { id: data.paymentAttemptId } });
  if (
    !attempt ||
    attempt.orderId !== data.orderId ||
    attempt.amountMinor !== data.amountMinor ||
    attempt.currency !== data.currency
  ) {
    // 422: retrying will not help. In production this would alert someone to reconcile by hand.
    throw unprocessable('UNKNOWN_PAYMENT', 'The event does not match any payment attempt', {
      paymentAttemptId: data.paymentAttemptId,
    });
  }
  return attempt;
}

async function onChargeSucceeded(tx: Tx, event: EventOf<'charge.succeeded'>, now: Date) {
  const { data } = event;
  const attempt = await findAttempt(tx, data);
  const amount = formatMoney(attempt.amountMinor, attempt.currency);

  const settled = await tx.paymentAttempt.updateMany({
    where: { id: attempt.id, status: 'processing' },
    data: { status: 'succeeded', completedAt: now },
  });
  if (settled.count === 0) return; // this attempt already has its final result

  // Conditional update, the same idea as in expiry: of "paid" and "expired", whichever commits
  // first wins and the other's condition no longer matches. An order can never be both.
  const paid = await tx.order.updateMany({
    where: { id: data.orderId, paymentStatus: 'pending' },
    data: { paymentStatus: 'paid', status: 'confirmed', paidAt: now },
  });

  if (paid.count === 1) {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: data.orderId },
      select: { customerId: true, couponId: true, customerEmail: true },
    });
    if (order.couponId) {
      await tx.discountCoupon.updateMany({
        where: { id: order.couponId, status: 'reserved' },
        data: { status: 'used' },
      });
    }
    await tx.customer.update({
      where: { id: order.customerId },
      data: { completedOrdersCount: { increment: 1 } },
    });
    await tx.orderEvent.create({
      data: {
        orderId: data.orderId,
        type: 'payment.succeeded',
        message: `Payment of ${amount} received. The order is confirmed.`,
        data: { paymentAttemptId: attempt.id },
        createdAt: now,
      },
    });
    // "We owe this customer an email" is recorded together with the payment; the worker sends it.
    await tx.notification.create({
      data: { orderId: data.orderId, type: ORDER_CONFIRMATION, recipient: order.customerEmail },
    });
    await addOutboxEvent(tx, {
      type: 'order.paid',
      aggregateId: data.orderId,
      payload: { orderId: data.orderId },
    });
    return;
  }

  // The order stopped waiting for payment while the provider was charging (normally: the expiry
  // sweeper cancelled it and released its stock). We must not keep money for goods we no longer
  // hold, so the payment is refunded automatically. See docs/ASSUMPTIONS.md #20.
  const existingRefund = await tx.refund.findUnique({ where: { orderId: data.orderId } });
  if (existingRefund) {
    // Cannot happen with one attempt at a time, but money is involved: leave a visible trace.
    await tx.orderEvent.create({
      data: {
        orderId: data.orderId,
        type: 'payment.needs_review',
        message: `An extra payment of ${amount} was received and needs a manual refund.`,
        data: { paymentAttemptId: attempt.id },
        createdAt: now,
      },
    });
    return;
  }
  const refund = await tx.refund.create({
    data: {
      orderId: data.orderId,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      reason: 'late_payment_after_expiry',
      createdAt: now,
    },
  });
  await tx.orderEvent.create({
    data: {
      orderId: data.orderId,
      type: 'payment.late',
      message: `Payment of ${amount} arrived after the order had expired. It is being refunded automatically.`,
      data: { paymentAttemptId: attempt.id, refundId: refund.id },
      createdAt: now,
    },
  });
  await addOutboxEvent(tx, {
    type: 'refund.requested',
    aggregateId: data.orderId,
    payload: {
      refundId: refund.id,
      orderId: data.orderId,
      amountMinor: refund.amountMinor,
      currency: refund.currency,
    },
  });
}

async function onChargeFailed(tx: Tx, event: EventOf<'charge.failed'>, now: Date) {
  const { data } = event;
  const attempt = await findAttempt(tx, data);

  const settled = await tx.paymentAttempt.updateMany({
    where: { id: attempt.id, status: 'processing' },
    data: { status: 'failed', failureReason: data.failureReason, completedAt: now },
  });
  if (settled.count === 0) return;

  // A failed attempt does not end the order: the customer can try again until it expires.
  await tx.orderEvent.create({
    data: {
      orderId: data.orderId,
      type: 'payment.failed',
      message: `Payment failed: ${data.failureReason}. You can try again until the order expires.`,
      data: { paymentAttemptId: attempt.id },
      createdAt: now,
    },
  });
}

async function onRefundSucceeded(tx: Tx, event: EventOf<'refund.succeeded'>, now: Date) {
  const { data } = event;
  const refund = await tx.refund.findUnique({ where: { id: data.refundId } });
  // Like a charge: the provider must confirm exactly what we asked for.
  if (
    !refund ||
    refund.orderId !== data.orderId ||
    refund.amountMinor !== data.amountMinor ||
    refund.currency !== data.currency
  ) {
    throw unprocessable('UNKNOWN_REFUND', 'The event does not match any refund', {
      refundId: data.refundId,
    });
  }

  const settled = await tx.refund.updateMany({
    where: { id: refund.id, status: 'pending' },
    data: { status: 'succeeded', completedAt: now },
  });
  if (settled.count === 0) return;

  // A refund the customer asked for moves the order to "refunded". An automatic refund of a late
  // payment leaves the order as it is (expired / cancelled): it was never paid.
  const refunded = await tx.order.updateMany({
    where: { id: data.orderId, paymentStatus: 'refund_pending' },
    data: { paymentStatus: 'refunded', status: 'refunded', refundedAt: now },
  });
  const releasedBackorders = refunded.count === 1 ? await releaseBackorders(tx, data.orderId) : 0;

  const amount = formatMoney(refund.amountMinor, refund.currency);
  const released =
    releasedBackorders > 0
      ? ` ${releasedBackorders} backordered ${releasedBackorders === 1 ? 'unit was' : 'units were'} cancelled.`
      : '';
  await tx.orderEvent.create({
    data: {
      orderId: data.orderId,
      type: 'refund.succeeded',
      message: `Refund of ${amount} completed.${released}`,
      data: { refundId: refund.id, releasedBackorders },
      createdAt: now,
    },
  });
}

/**
 * A refunded order's backordered units are no longer owed, so the backorder is reduced
 * (docs/ASSUMPTIONS.md #9). Units that were in stock are not put back: they may have shipped,
 * and restocking belongs to a returns process.
 *
 * A backorder is only owed while the product's stock is below zero. If stock arrived in the
 * meantime, the unit may have shipped as well. So the increment stops at zero: it can lower what
 * we owe, but never create sellable stock that may not exist. The product row is locked while we
 * read and change it, so a concurrent order cannot slip in between. Returns the units released.
 */
async function releaseBackorders(tx: Tx, orderId: string): Promise<number> {
  const lines = await tx.orderLine.findMany({
    where: { orderId, backorderedQuantity: { gt: 0 } },
    select: { productId: true, backorderedQuantity: true },
    orderBy: { productId: 'asc' }, // same lock order as createOrder and expiry: no deadlocks
  });
  let released = 0;
  for (const line of lines) {
    const [product] = await tx.$queryRaw<Array<{ inStock: number }>>`
      SELECT "inStock" FROM "Product" WHERE id = ${line.productId} FOR UPDATE`;
    const owed = Math.max(-(product?.inStock ?? 0), 0);
    const release = Math.min(line.backorderedQuantity, owed);
    if (release === 0) continue;
    await tx.product.update({
      where: { id: line.productId },
      data: { inStock: { increment: release } },
    });
    released += release;
  }
  return released;
}
