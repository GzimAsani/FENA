// Payment expiry: orders still unpaid after their payment window (10 minutes) are cancelled and
// their reservations released. Run by the worker on a schedule, so it does not depend on the
// customer or on the browser being open. See docs/ASSUMPTIONS.md #19.
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../../db.js';

type Db = typeof PrismaClientInstance;

export interface ExpiryResult {
  expired: number;
  failed: number;
}

/**
 * Expires one order in its own transaction. The first statement is a conditional update
 * ("only if still pending and past the deadline"), which makes it safe against:
 *  - two sweepers working at once: the second one updates 0 rows and stops;
 *  - a payment arriving at the same moment: whichever commits first wins, and the other's
 *    condition no longer matches.
 * Returns false when there was nothing to do.
 */
export async function expireOrder(db: Db, orderId: string, now: Date): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, paymentStatus: 'pending', expiresAt: { lte: now } },
      data: { paymentStatus: 'expired', status: 'cancelled', expiredAt: now },
    });
    if (count === 0) return false;

    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        customerId: true,
        couponId: true,
        lines: { select: { productId: true, quantity: true } },
      },
    });

    // Put the reserved units back (for backorder products this reduces the backorder).
    // Same product order as in createOrder, so the two cannot deadlock.
    const lines = [...order.lines].sort((a, b) => a.productId.localeCompare(b.productId));
    for (const line of lines) {
      await tx.product.update({
        where: { id: line.productId },
        data: { inStock: { increment: line.quantity } },
      });
    }

    if (order.couponId) {
      await tx.discountCoupon.updateMany({
        where: { id: order.couponId, status: 'reserved' },
        data: { status: 'available' },
      });
    }

    await tx.customer.update({
      where: { id: order.customerId },
      data: { abandonedOrdersCount: { increment: 1 } },
    });

    await tx.orderEvent.create({
      data: {
        orderId,
        type: 'order.expired',
        message:
          'Not paid within the payment window. The order was cancelled and the reserved items and coupon were released.',
        createdAt: now,
      },
    });
    return true;
  });
}

/**
 * Expires every overdue unpaid order, in batches. A failing order is logged and skipped, so one
 * bad order cannot block the others; it is retried on the next scheduled run.
 */
export async function expireUnpaidOrders(
  db: Db,
  opts: { now?: Date; batchSize?: number; log?: Logger } = {},
): Promise<ExpiryResult> {
  const now = opts.now ?? new Date();
  const batchSize = opts.batchSize ?? 100;
  const result: ExpiryResult = { expired: 0, failed: 0 };

  for (;;) {
    const due = await db.order.findMany({
      where: { paymentStatus: 'pending', expiresAt: { lte: now } },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: batchSize,
    });

    let failedInBatch = 0;
    for (const { id } of due) {
      try {
        if (await expireOrder(db, id, now)) result.expired++;
      } catch (err) {
        failedInBatch++;
        opts.log?.error({ err, orderId: id }, 'failed to expire order');
      }
    }
    result.failed += failedInBatch;

    // Stop when the backlog is cleared, or when failures mean the same orders would come back.
    if (due.length < batchSize || failedInBatch > 0) return result;
  }
}
