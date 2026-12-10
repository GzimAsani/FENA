// Cancelling an unpaid order: stock and coupon back at once, only while unpaid, never twice, and
// never while a payment is in progress.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import type { App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { expireUnpaidOrders } from '../src/modules/orders/expiry.js';
import { createTestApp, errorCode, payOrder, placeOrder, postJson, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const cancel = (orderId: string, key: string = randomUUID()) =>
  app.inject({
    method: 'POST',
    url: `/orders/${orderId}/cancel`,
    headers: { 'idempotency-key': key },
  });
const pay = (orderId: string, simulate: 'success' | 'failure' = 'success') =>
  postJson(app, `/orders/${orderId}/payments`, { simulate }, { 'idempotency-key': randomUUID() });

async function newOrder(items = [{ productId: 'prd_001', quantity: 2 }]): Promise<Order> {
  const res = await placeOrder(app, { email: 'alice@example.com', items, couponCode: 'WELCOME10' });
  expect(res.statusCode).toBe(201);
  return res.json() as Order;
}

const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const couponStatus = async () =>
  (
    await prisma.discountCoupon.findFirstOrThrow({
      where: { customerId: 'cus_001', code: 'WELCOME10' },
    })
  ).status;
const abandoned = async () =>
  (await prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } })).abandonedOrdersCount;

describe('POST /orders/:orderId/cancel', () => {
  it('cancels an order awaiting payment and releases its stock and coupon at once', async () => {
    const abandonedBefore = await abandoned();
    const order = await newOrder(); // 2 oak tables: 5 → 3 in stock, WELCOME10 reserved
    expect(await stockOf('prd_001')).toBe(3);

    const res = await cancel(order.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ paymentStatus: 'cancelled', status: 'cancelled' });
    expect((res.json() as Order).cancelledAt).not.toBeNull();
    expect((res.json() as Order).events.at(-1)?.type).toBe('order.cancelled');
    expect(await stockOf('prd_001')).toBe(5);
    expect(await couponStatus()).toBe('available');
    expect(await abandoned()).toBe(abandonedBefore + 1); // never paid (ASSUMPTIONS #22)
  });

  it('cancels backordered units too', async () => {
    await newOrder([{ productId: 'prd_010', quantity: 3 }]); // standing desk: 2 in stock → -1
    const order = (await prisma.order.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })).id;
    expect(await stockOf('prd_010')).toBe(-1);

    await cancel(order);

    expect(await stockOf('prd_010')).toBe(2);
  });

  it('replays the same request, and refuses a second cancel (409)', async () => {
    const order = await newOrder();
    const key = randomUUID();
    const first = await cancel(order.id, key);
    const replay = await cancel(order.id, key);
    const second = await cancel(order.id);

    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    expect(second.statusCode).toBe(409);
    expect(errorCode(second)).toBe('ORDER_NOT_CANCELLABLE');
    expect(await stockOf('prd_001')).toBe(5); // released once
  });

  it('refuses paid orders (409), unknown orders (404) and a missing key (400)', async () => {
    const paid = await payOrder(app, (await newOrder()).id);
    const res = await cancel(paid.id);
    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('ORDER_NOT_CANCELLABLE');

    expect((await cancel(randomUUID())).statusCode).toBe(404);
    const noKey = await app.inject({ method: 'POST', url: `/orders/${paid.id}/cancel` });
    expect(noKey.statusCode).toBe(400);
  });

  it('refuses while a payment is being processed, and allows it after a declined payment', async () => {
    const order = await newOrder();
    expect((await pay(order.id, 'failure')).statusCode).toBe(202); // processing, no result yet

    const res = await cancel(order.id);
    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('PAYMENT_IN_PROGRESS');

    // The provider declines: the attempt has a result, so the order can be cancelled.
    await prisma.paymentAttempt.updateMany({
      where: { orderId: order.id },
      data: { status: 'failed', failureReason: 'declined' },
    });
    expect((await cancel(order.id)).statusCode).toBe(200);
  });

  it('cannot be paid after it was cancelled (409)', async () => {
    const order = await newOrder();
    await cancel(order.id);

    const res = await pay(order.id);
    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('ORDER_NOT_PAYABLE');
  });
});

describe('cancel races', () => {
  it('cancel and pay at the same moment: exactly one of them succeeds', async () => {
    for (let i = 0; i < 5; i++) {
      await resetData();
      const order = await newOrder();

      const [cancelled, paying] = await Promise.all([cancel(order.id), pay(order.id)]);

      const winners = [cancelled.statusCode === 200, paying.statusCode === 202].filter(Boolean);
      expect(winners).toHaveLength(1);
      expect([cancelled.statusCode, paying.statusCode].sort()).toEqual(
        cancelled.statusCode === 200 ? [200, 409] : [202, 409],
      );
    }
  });

  it('cancel and the expiry job at the same moment: the order is released once', async () => {
    for (let i = 0; i < 5; i++) {
      await resetData();
      const abandonedBefore = await abandoned();
      const order = await newOrder();
      await prisma.order.update({
        where: { id: order.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      await Promise.all([cancel(order.id), expireUnpaidOrders(prisma)]);

      const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(['cancelled', 'expired']).toContain(after.paymentStatus);
      expect(await stockOf('prd_001')).toBe(5); // not 7
      expect(await abandoned()).toBe(abandonedBefore + 1); // not +2
    }
  });
});
