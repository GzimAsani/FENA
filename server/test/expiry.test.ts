// Payment expiry: overdue unpaid orders are cancelled and their reservations released.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { startMaintenanceWorker } from '../src/jobs/maintenance.worker.js';
import { logger } from '../src/lib/logger.js';
import { expireUnpaidOrders } from '../src/modules/orders/expiry.js';
import { mockProviderStatus } from '../src/modules/payments/mock-provider.js';
import { closeQueues, createQueues, type Queues } from '../src/queue/queues.js';
import { createRedisConnection } from '../src/queue/redis.js';
import { createTestApp, placeOrder, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const TEN_MINUTES = 10 * 60 * 1000;
const alice = 'alice@example.com';

async function orderFor(
  items: Array<{ productId: string; quantity: number }>,
  couponCode?: string,
) {
  const res = await placeOrder(app, { email: alice, items, ...(couponCode && { couponCode }) });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; createdAt: string };
}
const at = (order: { createdAt: string }, offsetMs: number) =>
  new Date(Date.parse(order.createdAt) + offsetMs);
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const abandonedCount = async () =>
  (await prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } })).abandonedOrdersCount;

describe('expireUnpaidOrders', () => {
  it('leaves orders alone until the payment window has passed', async () => {
    const order = await orderFor([{ productId: 'prd_001', quantity: 1 }]);

    const result = await expireUnpaidOrders(prisma, { now: at(order, TEN_MINUTES - 1000) });

    expect(result).toEqual({ expired: 0, failed: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      'pending',
    );
  });

  it('cancels an overdue order and releases its stock and coupon', async () => {
    const abandonedBefore = await abandonedCount();
    const order = await orderFor(
      [
        { productId: 'prd_001', quantity: 2 }, // oak table: 5 in stock
        { productId: 'prd_010', quantity: 3 }, // standing desk: 2 in stock, 1 backordered
      ],
      'WELCOME10',
    );
    expect(await stockOf('prd_001')).toBe(3);
    expect(await stockOf('prd_010')).toBe(-1);

    const result = await expireUnpaidOrders(prisma, { now: at(order, TEN_MINUTES) });

    expect(result).toEqual({ expired: 1, failed: 0 });
    const expired = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    expect(expired).toMatchObject({ status: 'cancelled', paymentStatus: 'expired' });
    expect(expired.expiredAt).not.toBeNull();
    expect(expired.events.map((e) => e.type)).toEqual(['order.created', 'order.expired']);

    expect(await stockOf('prd_001')).toBe(5); // back on the shelf
    expect(await stockOf('prd_010')).toBe(2); // backorder cancelled too
    const coupon = await prisma.discountCoupon.findFirstOrThrow({ where: { code: 'WELCOME10' } });
    expect(coupon.status).toBe('available');
    expect(await abandonedCount()).toBe(abandonedBefore + 1);
  });

  it('is safe to run repeatedly: an order is expired and restocked only once', async () => {
    const abandonedBefore = await abandonedCount();
    const order = await orderFor([{ productId: 'prd_001', quantity: 1 }]);
    const later = at(order, TEN_MINUTES);

    await expireUnpaidOrders(prisma, { now: later });
    expect(await expireUnpaidOrders(prisma, { now: later })).toEqual({ expired: 0, failed: 0 });

    expect(await stockOf('prd_001')).toBe(5);
    expect(await abandonedCount()).toBe(abandonedBefore + 1);
  });

  it('does not touch orders that were paid', async () => {
    const order = await orderFor([{ productId: 'prd_001', quantity: 1 }]);
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: 'paid', status: 'confirmed' },
    });

    expect(await expireUnpaidOrders(prisma, { now: at(order, TEN_MINUTES) })).toEqual({
      expired: 0,
      failed: 0,
    });
    expect(await stockOf('prd_001')).toBe(4);
  });

  it('expires each order once when two sweepers run at the same time', async () => {
    const abandonedBefore = await abandonedCount();
    const orders = [];
    for (let i = 0; i < 4; i++)
      orders.push(await orderFor([{ productId: 'prd_008', quantity: 1 }]));
    expect(await stockOf('prd_008')).toBe(46);
    const later = at(orders[3]!, TEN_MINUTES);

    const [a, b] = await Promise.all([
      expireUnpaidOrders(prisma, { now: later }),
      expireUnpaidOrders(prisma, { now: later }),
    ]);

    expect(a.expired + b.expired).toBe(4);
    expect(await stockOf('prd_008')).toBe(50); // restocked exactly once per order
    expect(await abandonedCount()).toBe(abandonedBefore + 4);
  });
});

describe('scheduled expiry in the worker (end to end)', () => {
  let redis: ReturnType<typeof createRedisConnection>;
  let workerRedis: ReturnType<typeof createRedisConnection>;
  let queues: Queues;

  beforeAll(async () => {
    redis = createRedisConnection('producer');
    workerRedis = createRedisConnection('worker');
    queues = createQueues(redis);
    await queues.maintenance.obliterate({ force: true });
  });
  afterAll(async () => {
    await queues.maintenance.obliterate({ force: true });
    await closeQueues(queues);
    redis.disconnect();
    workerRedis.disconnect();
  });

  it('expires an overdue order without any request from the customer', async () => {
    const order = await orderFor([{ productId: 'prd_003', quantity: 1 }]); // last bookshelf
    // Move the deadline into the past instead of waiting 10 minutes
    await prisma.order.update({
      where: { id: order.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const worker = await startMaintenanceWorker({
      db: prisma,
      queues,
      connection: workerRedis,
      expirySweepEveryMs: 200,
      paymentProvider: mockProviderStatus,
      log: logger,
    });
    try {
      await expect
        .poll(
          async () =>
            (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus,
          { timeout: 5_000, interval: 100 },
        )
        .toBe('expired');
      expect(await stockOf('prd_003')).toBe(1); // the bookshelf is for sale again

      // The worker also schedules reconciliation (every minute) and retention (daily).
      const schedulers = await queues.maintenance.getJobSchedulers();
      expect(schedulers.map((s) => s.key).sort()).toEqual([
        'delete-expired-records',
        'expire-unpaid-orders',
        'reconcile-provider-results',
      ]);
    } finally {
      await worker.close();
    }
  });
});
