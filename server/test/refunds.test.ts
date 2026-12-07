// Customer refunds: only paid orders, once, asynchronously confirmed by the provider.
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import type { App } from '../src/app.js';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { startPaymentsWorker } from '../src/jobs/payments.worker.js';
import { logger } from '../src/lib/logger.js';
import { expireUnpaidOrders } from '../src/modules/orders/expiry.js';
import { refundResultEvent } from '../src/modules/payments/mock-provider.js';
import { SIGNATURE_HEADER, signWebhook } from '../src/modules/payments/signature.js';
import { startOutboxRelay } from '../src/outbox/relay.js';
import { closeQueues, createQueues, type Queues } from '../src/queue/queues.js';
import { createRedisConnection } from '../src/queue/redis.js';
import { createTestApp, errorCode, payOrder, placeOrder, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const refund = (orderId: string, key: string = randomUUID()) =>
  app.inject({
    method: 'POST',
    url: `/orders/${orderId}/refund`,
    headers: { 'idempotency-key': key },
  });

async function unpaidOrder(couponCode?: string): Promise<Order> {
  const res = await placeOrder(app, {
    email: 'alice@example.com',
    items: [{ productId: 'prd_001', quantity: 2 }], // oak table, 5 in stock
    ...(couponCode && { couponCode }),
  });
  expect(res.statusCode).toBe(201);
  return res.json() as Order;
}
const paidOrder = async (couponCode?: string) => payOrder(app, (await unpaidOrder(couponCode)).id);

/** The provider's signed "refund succeeded" webhook. */
async function confirmRefund(order: Order) {
  const body = JSON.stringify(
    refundResultEvent({
      refundId: order.refund!.id,
      orderId: order.id,
      amountMinor: order.refund!.amountMinor,
      currency: order.refund!.currency,
    }),
  );
  const res = await app.inject({
    method: 'POST',
    url: '/webhooks/payment-provider',
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signWebhook(config.PAYMENT_WEBHOOK_SECRET, body),
    },
    payload: body,
  });
  expect(res.statusCode).toBe(200);
}

const customer = () => prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } });
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;

describe('POST /orders/:orderId/refund', () => {
  it('moves a paid order to refund_pending and asks the provider for a full refund', async () => {
    const order = await paidOrder();

    const res = await refund(order.id);

    expect(res.statusCode).toBe(202);
    const body = res.json() as Order;
    expect(body).toMatchObject({ paymentStatus: 'refund_pending', status: 'confirmed' });
    expect(body.refundRequestedAt).not.toBeNull();
    expect(body.refund).toMatchObject({
      status: 'pending',
      reason: 'customer_request',
      amountMinor: order.totalMinor, // full refund
      currency: order.currency,
    });
    expect(body.events.at(-1)?.type).toBe('refund.requested');

    const outbox = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: order.id, type: 'refund.requested' },
    });
    expect(outbox.payload).toEqual({
      refundId: body.refund!.id,
      orderId: order.id,
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
  });

  it("the provider's confirmation completes it; stock, coupon and counters stay as they were", async () => {
    const order = await paidOrder('WELCOME10');
    const before = { stock: await stockOf('prd_001'), customer: await customer() };

    const requested = (await refund(order.id)).json() as Order;
    await confirmRefund(requested);

    const done = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { refund: true },
    });
    expect(done).toMatchObject({ paymentStatus: 'refunded', status: 'refunded' });
    expect(done.refundedAt).not.toBeNull();
    expect(done.refund).toMatchObject({ status: 'succeeded' });
    // Assumptions #9, #16, #22: no restock, coupon not returned, counters unchanged.
    expect(await stockOf('prd_001')).toBe(before.stock);
    const coupon = await prisma.discountCoupon.findFirstOrThrow({ where: { code: 'WELCOME10' } });
    expect(coupon.status).toBe('used');
    const after = await customer();
    expect(after.completedOrdersCount).toBe(before.customer.completedOrdersCount);
    expect(after.abandonedOrdersCount).toBe(before.customer.abandonedOrdersCount);
  });

  it('cancels the backordered units, but does not restock units that were in stock', async () => {
    const placed = await placeOrder(app, {
      email: 'alice@example.com',
      items: [
        { productId: 'prd_001', quantity: 2 }, // oak table: 5 in stock
        { productId: 'prd_010', quantity: 3 }, // standing desk: 2 in stock, 1 backordered
      ],
    });
    const order = await payOrder(app, (placed.json() as Order).id);
    expect(await stockOf('prd_010')).toBe(-1); // we owe one desk

    await confirmRefund((await refund(order.id)).json() as Order);

    expect(await stockOf('prd_010')).toBe(0); // no longer owed; the 2 desks in stock stay sold
    expect(await stockOf('prd_001')).toBe(3);
    const last = await prisma.orderEvent.findFirstOrThrow({
      where: { orderId: order.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(last.message).toMatch(/completed\. 1 backordered unit was cancelled\.$/);
  });

  it('never raises stock above zero when releasing a backorder (stock may have arrived and shipped)', async () => {
    const placed = await placeOrder(app, {
      email: 'alice@example.com',
      items: [{ productId: 'prd_010', quantity: 4 }], // 2 in stock, 2 backordered → -2
    });
    const order = await payOrder(app, (placed.json() as Order).id);
    const requested = (await refund(order.id)).json() as Order;
    // A supplier delivered one desk in the meantime, which may already be on its way to Alice.
    await prisma.product.update({ where: { id: 'prd_010' }, data: { inStock: { increment: 1 } } });

    await confirmRefund(requested);

    expect(await stockOf('prd_010')).toBe(0); // only the one desk still owed is released, not 2
  });

  it('completes a refund only for the exact amount and currency requested (422 otherwise)', async () => {
    const order = await paidOrder();
    const requested = (await refund(order.id)).json() as Order;
    const send = (amountMinor: number, currency: 'GBP' | 'EUR') => {
      const body = JSON.stringify(
        refundResultEvent({
          refundId: requested.refund!.id,
          orderId: order.id,
          amountMinor,
          currency,
        }),
      );
      return app.inject({
        method: 'POST',
        url: '/webhooks/payment-provider',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER]: signWebhook(config.PAYMENT_WEBHOOK_SECRET, body),
        },
        payload: body,
      });
    };
    const { amountMinor, currency } = requested.refund!;

    for (const res of [await send(amountMinor - 1, currency), await send(amountMinor, 'EUR')]) {
      expect(res.statusCode).toBe(422);
      expect(errorCode(res)).toBe('UNKNOWN_REFUND');
    }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      paymentStatus: 'refund_pending',
      refundedAt: null,
    });

    expect((await send(amountMinor, currency)).statusCode).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      'refunded',
    );
  });

  it('replays the same request (same Idempotency-Key) without a second refund', async () => {
    const order = await paidOrder();
    const key = randomUUID();

    const first = await refund(order.id, key);
    const second = await refund(order.id, key);

    expect(second.statusCode).toBe(202);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('creates exactly one refund when several requests arrive at the same moment', async () => {
    const order = await paidOrder();

    const results = await Promise.all(Array.from({ length: 6 }, () => refund(order.id)));

    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409, 409, 409, 409, 409]);
    expect(errorCode(results.find((r) => r.statusCode === 409)!)).toBe('REFUND_ALREADY_REQUESTED');
    expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(1);
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: order.id, type: 'refund.requested' },
      }),
    ).toBe(1);
  });

  it('refuses a second refund, before and after the first one completes (409)', async () => {
    const order = await paidOrder();
    const requested = (await refund(order.id)).json() as Order;

    const whilePending = await refund(order.id);
    await confirmRefund(requested);
    const afterRefunded = await refund(order.id);

    for (const res of [whilePending, afterRefunded]) {
      expect(res.statusCode).toBe(409);
      expect(errorCode(res)).toBe('REFUND_ALREADY_REQUESTED');
    }
  });

  it('refuses unpaid and expired orders (409) and unknown ones (404)', async () => {
    const pending = await unpaidOrder();
    const notPaid = await refund(pending.id);
    expect(notPaid.statusCode).toBe(409);
    expect(errorCode(notPaid)).toBe('ORDER_NOT_REFUNDABLE');

    await prisma.order.update({
      where: { id: pending.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expireUnpaidOrders(prisma);
    const expired = await refund(pending.id);
    expect(expired.statusCode).toBe(409);
    expect(errorCode(expired)).toBe('ORDER_NOT_REFUNDABLE');

    expect((await refund(randomUUID())).statusCode).toBe(404);
    expect(await prisma.refund.count()).toBe(0);
  });

  it('requires an Idempotency-Key (400)', async () => {
    const order = await paidOrder();
    const res = await app.inject({ method: 'POST', url: `/orders/${order.id}/refund` });
    expect(res.statusCode).toBe(400);
  });
});

describe('refund end to end (worker and mock provider)', () => {
  let server: App;
  let redis: ReturnType<typeof createRedisConnection>;
  let workerRedis: ReturnType<typeof createRedisConnection>;
  let queues: Queues;

  beforeAll(async () => {
    server = await buildApp();
    await server.listen({ port: 0, host: '127.0.0.1' });
    redis = createRedisConnection('producer');
    workerRedis = createRedisConnection('worker');
    queues = createQueues(redis);
  });
  beforeEach(async () => {
    await Promise.all(Object.values(queues).map((q) => q.obliterate({ force: true })));
  });
  afterAll(async () => {
    await closeQueues(queues);
    redis.disconnect();
    workerRedis.disconnect();
    await server.close();
  });

  it('API → outbox → relay → provider → signed webhook → refunded', async () => {
    const order = await paidOrder();
    const port = (server.server.address() as AddressInfo).port;
    const relay = startOutboxRelay({ db: prisma, queues, intervalMs: 50, log: logger });
    const worker = startPaymentsWorker({
      connection: workerRedis,
      webhook: {
        url: `http://127.0.0.1:${port}/webhooks/payment-provider`,
        secret: config.PAYMENT_WEBHOOK_SECRET,
      },
      providerDelayMs: 0,
      log: logger,
    });
    try {
      expect((await refund(order.id)).statusCode).toBe(202);

      await expect
        .poll(
          async () =>
            (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus,
          { timeout: 8_000, interval: 100 },
        )
        .toBe('refunded');
    } finally {
      await worker.close();
      await relay.stop();
    }
  });
});
