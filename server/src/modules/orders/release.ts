// What happens when an unpaid order ends without payment, whether it expired or the customer
// cancelled it: everything it reserved goes back, and the customer's abandoned-orders counter goes up.
import type { Prisma } from '../../generated/prisma/client.js';

/** Call inside the transaction that moved the order out of "pending" (exactly once per order). */
export async function releaseReservations(tx: Prisma.TransactionClient, orderId: string) {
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

  // "Abandoned" = never paid, whether it ran out of time or was cancelled (ASSUMPTIONS #22).
  await tx.customer.update({
    where: { id: order.customerId },
    data: { abandonedOrdersCount: { increment: 1 } },
  });
}
