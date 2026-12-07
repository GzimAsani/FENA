// Payments: starting a payment, provider webhooks (signatures, duplicates), the payment vs expiry
// race, late payments, and the mock provider running in the worker end to end.
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import type { App } from '../src/app.js';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { startPaymentsWorker } from '../src/jobs/payments.worker.js';
import { logger } from '../src/lib/logger.js';
import { expireUnpaidOrders } from '../src/modules/orders/expiry.js';
import {
  chargeResultEvent,
  deliverWebhook,
  refundResultEvent,
  SIMULATED_DECLINE_REASON,
} from '../src/modules/payments/mock-provider.js';
import type { ProviderEvent } from '../src/modules/payments/provider-events.js';
import { SIGNATURE_HEADER, signWebhook } from '../src/modules/payments/signature.js';
import { startOutboxRelay } from '../src/outbox/relay.js';
import { closeQueues, createQueues, type Queues } from '../src/queue/queues.js';
import { createRedisConnection } from '../src/queue/redis.js';
import { createTestApp, errorCode, placeOrder, postJson, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const alice = 'alice@example.com';
const secret = config.PAYMENT_WEBHOOK_SECRET;

// ------------------------------------------------------------------ helpers

async function newOrder(couponCode?: string): Promise<Order> {
  const res = await placeOrder(app, {
    email: alice,
    items: [{ productId: 'prd_001', quantity: 1 }], // oak table, 5 in stock
    ...(couponCode && { couponCode }),
  });
  expect(res.statusCode).toBe(201);
  return res.json() as Order;
}

const pay = (orderId: string, simulate = 'success', key: string = randomUUID()) =>
  postJson(app, `/orders/${orderId}/payments`, { simulate }, { 'idempotency-key': key });

/** Starts a payment and returns what the provider will be asked to charge. */
async function startPayment(order: Order, simulate: 'success' | 'failure' = 'success') {
  const res = await pay(order.id, simulate);
  expect(res.statusCode).toBe(202);
  const attempt = (res.json() as Order).paymentAttempts.at(-1)!;
  return {
    paymentAttemptId: attempt.id,
    orderId: order.id,
    amountMinor: attempt.amountMinor,
    currency: attempt.currency,
    simulate,
  };
}

/** Sends a webhook the way the provider does: raw JSON body plus signature header. */
function sendWebhook(
  event: ProviderEvent | Record<string, unknown>,
  opts: { secret?: string; signedAt?: Date; body?: string; header?: string | null } = {},
) {
  const body = opts.body ?? JSON.stringify(event);
  const signature =
    opts.header === undefined
      ? signWebhook(opts.secret ?? secret, body, opts.signedAt)
      : opts.header;
  return app.inject({
    method: 'POST',
    url: '/webhooks/payment-provider',
    headers: {
      'content-type': 'application/json',
      ...(signature && { [SIGNATURE_HEADER]: signature }),
    },
    payload: body,
  });
}

const loadOrder = (id: string) =>
  prisma.order.findUniqueOrThrow({
    where: { id },
    include: { paymentAttempts: true, refund: true, events: { orderBy: { createdAt: 'asc' } } },
  });
const customer = () => prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } });
const coupon = (code: string) =>
  prisma.discountCoupon.findFirstOrThrow({ where: { customerId: 'cus_001', code } });
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const outboxTypes = async (orderId: string) =>
  (
    await prisma.outboxEvent.findMany({
      where: { aggregateId: orderId },
      orderBy: { createdAt: 'asc' },
    })
  ).map((e) => e.type);
const moveDeadlineToPast = (orderId: string) =>
  prisma.order.update({ where: { id: orderId }, data: { expiresAt: new Date(Date.now() - 1000) } });

// ------------------------------------------------------------------ starting a payment

describe('POST /orders/:orderId/payments', () => {
  it('creates a processing attempt and asks the provider to charge (outbox)', async () => {
    const order = await newOrder();

    const res = await pay(order.id);

    expect(res.statusCode).toBe(202);
    const body = res.json() as Order;
    expect(body.paymentStatus).toBe('pending');
    expect(body.paymentAttempts).toHaveLength(1);
    expect(body.paymentAttempts[0]).toMatchObject({
      status: 'processing',
      simulatedOutcome: 'success',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    expect(body.events.map((e) => e.type)).toEqual(['order.created', 'payment.started']);

    const outbox = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: order.id } });
    expect(outbox.type).toBe('payment.requested');
    expect(outbox.payload).toEqual({
      paymentAttemptId: body.paymentAttempts[0]!.id,
      orderId: order.id,
      amountMinor: order.totalMinor,
      currency: order.currency,
      simulate: 'success',
    });
  });

  it('replays the same request (same Idempotency-Key) without a second attempt', async () => {
    const order = await newOrder();
    const key = randomUUID();

    const first = await pay(order.id, 'success', key);
    const second = await pay(order.id, 'success', key);

    expect(second.statusCode).toBe(202);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('refuses a second payment while one is in progress (409), even when sent at the same moment', async () => {
    const order = await newOrder();

    const results = await Promise.all(Array.from({ length: 6 }, () => pay(order.id)));

    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409, 409, 409, 409, 409]);
    expect(errorCode(results.find((r) => r.statusCode === 409)!)).toBe('PAYMENT_IN_PROGRESS');
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('refuses payment after the payment window, even before the sweeper has run (409)', async () => {
    const order = await newOrder();
    await moveDeadlineToPast(order.id); // still "pending": the sweeper has not run

    const res = await pay(order.id);

    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('ORDER_EXPIRED');
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('refuses to pay an order that is already paid (409)', async () => {
    const order = await newOrder();
    await sendWebhook(chargeResultEvent(await startPayment(order)));

    const res = await pay(order.id);

    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('ORDER_NOT_PAYABLE');
  });

  it('answers 404 for an unknown order and 400 for an invalid body or missing key', async () => {
    expect((await pay(randomUUID())).statusCode).toBe(404);
    const order = await newOrder();
    expect((await pay(order.id, 'maybe')).statusCode).toBe(400);
    const noKey = await postJson(app, `/orders/${order.id}/payments`, { simulate: 'success' });
    expect(noKey.statusCode).toBe(400);
  });
});

// ------------------------------------------------------------------ webhook security

describe('webhook signature', () => {
  it.each([
    ['no signature', { header: null }],
    ['a signature made with another secret', { secret: 'not-the-real-secret-123' }],
    ['a signature older than 5 minutes', { signedAt: new Date(Date.now() - 6 * 60_000) }],
  ])('rejects a webhook with %s (401) and changes nothing', async (_name, opts) => {
    const order = await newOrder();
    const event = chargeResultEvent(await startPayment(order));

    const res = await sendWebhook(event, opts);

    expect(res.statusCode).toBe(401);
    expect(errorCode(res)).toBe('INVALID_SIGNATURE');
    expect((await loadOrder(order.id)).paymentStatus).toBe('pending');
    expect(await prisma.processedWebhookEvent.count()).toBe(0);
  });

  it('rejects a body changed after signing (401)', async () => {
    const order = await newOrder();
    const event = chargeResultEvent(await startPayment(order, 'failure'));
    const signedBody = JSON.stringify(event);
    const header = signWebhook(secret, signedBody);
    const tampered = signedBody.replace('charge.failed', 'charge.succeeded');

    const res = await sendWebhook(event, { body: tampered, header });

    expect(res.statusCode).toBe(401);
    expect((await loadOrder(order.id)).paymentStatus).toBe('pending');
  });

  it('answers 400 for a correctly signed but invalid event', async () => {
    const res = await sendWebhook({ id: 'evt_x', type: 'charge.exploded', data: {} });
    expect(res.statusCode).toBe(400);
  });

  it('answers 422 for an event about an unknown payment, and does not mark it processed', async () => {
    const order = await newOrder();
    const event = chargeResultEvent({
      ...(await startPayment(order)),
      paymentAttemptId: randomUUID(),
    });

    const res = await sendWebhook(event);

    expect(res.statusCode).toBe(422);
    expect(errorCode(res)).toBe('UNKNOWN_PAYMENT');
    expect(await prisma.processedWebhookEvent.count()).toBe(0);
  });

  it('pays an order only for the exact amount and currency that was charged (422 otherwise)', async () => {
    const order = await newOrder();
    const charge = await startPayment(order);

    // Correctly signed, about a real attempt, but not what we asked the provider to charge.
    for (const wrong of [
      { amountMinor: charge.amountMinor - 1 },
      { amountMinor: 100 },
      { currency: 'EUR' as const },
    ]) {
      const res = await sendWebhook(chargeResultEvent({ ...charge, ...wrong }));
      expect(res.statusCode).toBe(422);
      expect(errorCode(res)).toBe('UNKNOWN_PAYMENT');
    }
    expect(await loadOrder(order.id)).toMatchObject({ paymentStatus: 'pending', paidAt: null });
    expect(await prisma.processedWebhookEvent.count()).toBe(0);

    // The rejected events did not block the real confirmation (same event id).
    expect((await sendWebhook(chargeResultEvent(charge))).statusCode).toBe(200);
    expect((await loadOrder(order.id)).paymentStatus).toBe('paid');
  });
});

// ------------------------------------------------------------------ webhook outcomes

describe('charge webhooks', () => {
  it('a successful charge confirms the order, uses the coupon and queues the confirmation email', async () => {
    const before = await customer();
    const order = await newOrder('WELCOME10');
    expect((await coupon('WELCOME10')).status).toBe('reserved');

    const res = await sendWebhook(chargeResultEvent(await startPayment(order)));

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true, duplicate: false });
    const paid = await loadOrder(order.id);
    expect(paid).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
    expect(paid.paidAt).not.toBeNull();
    expect(paid.paymentAttempts[0]).toMatchObject({ status: 'succeeded' });
    expect(paid.events.map((e) => e.type)).toEqual([
      'order.created',
      'payment.started',
      'payment.succeeded',
    ]);
    expect((await coupon('WELCOME10')).status).toBe('used');
    expect((await customer()).completedOrdersCount).toBe(before.completedOrdersCount + 1);
    expect(await outboxTypes(order.id)).toEqual(['payment.requested', 'order.paid']);
  });

  it('processes a repeated delivery of the same event only once', async () => {
    const before = await customer();
    const order = await newOrder();
    const event = chargeResultEvent(await startPayment(order));

    const first = await sendWebhook(event);
    const second = await sendWebhook(event);

    expect(first.json()).toEqual({ received: true, duplicate: false });
    expect(second.statusCode).toBe(200); // acknowledged, so the provider stops retrying
    expect(second.json()).toEqual({ received: true, duplicate: true });
    expect((await customer()).completedOrdersCount).toBe(before.completedOrdersCount + 1);
    expect(await outboxTypes(order.id)).toEqual(['payment.requested', 'order.paid']);
  });

  it('processes the same event once when several deliveries arrive at the same moment', async () => {
    const before = await customer();
    const order = await newOrder();
    const event = chargeResultEvent(await startPayment(order));

    const results = await Promise.all(Array.from({ length: 5 }, () => sendWebhook(event)));

    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    const duplicates = results.map((r) => (r.json() as { duplicate: boolean }).duplicate);
    expect(duplicates.filter((d) => !d)).toHaveLength(1);
    expect((await customer()).completedOrdersCount).toBe(before.completedOrdersCount + 1);
    expect(
      (await loadOrder(order.id)).events.filter((e) => e.type === 'payment.succeeded'),
    ).toHaveLength(1);
  });

  it('a failed charge keeps the order open, and the customer can pay again', async () => {
    const order = await newOrder('WELCOME10');

    await sendWebhook(chargeResultEvent(await startPayment(order, 'failure')));

    const afterFailure = await loadOrder(order.id);
    expect(afterFailure).toMatchObject({ paymentStatus: 'pending', status: 'awaiting_payment' });
    expect(afterFailure.paymentAttempts[0]).toMatchObject({
      status: 'failed',
      failureReason: SIMULATED_DECLINE_REASON,
    });
    expect(afterFailure.events.at(-1)?.type).toBe('payment.failed');
    expect((await coupon('WELCOME10')).status).toBe('reserved'); // still held for this order

    await sendWebhook(chargeResultEvent(await startPayment(order, 'success')));

    const paid = await loadOrder(order.id);
    expect(paid.paymentStatus).toBe('paid');
    expect(paid.paymentAttempts.map((a) => a.status).sort()).toEqual(['failed', 'succeeded']);
  });
});

// ------------------------------------------------------------------ payment vs expiry

describe('payment vs expiry', () => {
  it('a payment that succeeds after the order expired is refunded automatically', async () => {
    const before = await customer();
    const order = await newOrder('WELCOME10');
    const charge = await startPayment(order);
    await moveDeadlineToPast(order.id);
    await expireUnpaidOrders(prisma); // the sweeper wins: stock and coupon released

    const res = await sendWebhook(chargeResultEvent(charge)); // the provider's success arrives late

    expect(res.statusCode).toBe(200);
    const late = await loadOrder(order.id);
    expect(late).toMatchObject({ paymentStatus: 'expired', status: 'cancelled', paidAt: null });
    expect(late.paymentAttempts[0]?.status).toBe('succeeded'); // the money really was taken...
    expect(late.refund).toMatchObject({
      status: 'pending', // ...so it is being given back
      reason: 'late_payment_after_expiry',
      amountMinor: charge.amountMinor,
    });
    expect(late.events.map((e) => e.type)).toEqual([
      'order.created',
      'payment.started',
      'order.expired',
      'payment.late',
    ]);
    expect(await outboxTypes(order.id)).toEqual(['payment.requested', 'refund.requested']);
    expect((await coupon('WELCOME10')).status).toBe('available'); // not consumed
    expect((await customer()).completedOrdersCount).toBe(before.completedOrdersCount);

    // The provider confirms the refund: recorded, and the order stays expired.
    await sendWebhook(
      refundResultEvent({
        refundId: late.refund!.id,
        orderId: order.id,
        amountMinor: charge.amountMinor,
        currency: charge.currency,
      }),
    );
    const refunded = await loadOrder(order.id);
    expect(refunded.refund?.status).toBe('succeeded');
    expect(refunded.paymentStatus).toBe('expired');
    expect(refunded.events.at(-1)?.type).toBe('refund.succeeded');
  });

  it('a payment that succeeds first is not expired by a later sweep', async () => {
    const order = await newOrder();
    await sendWebhook(chargeResultEvent(await startPayment(order)));
    await moveDeadlineToPast(order.id);

    expect(await expireUnpaidOrders(prisma)).toEqual({ expired: 0, failed: 0 });
    expect((await loadOrder(order.id)).paymentStatus).toBe('paid');
    expect(await stockOf('prd_001')).toBe(4);
  });

  it('when payment and expiry happen at the same moment, the result is always consistent', async () => {
    // A random head start for either side, so that both outcomes occur over the runs.
    const jitter = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 15));

    for (let i = 0; i < 8; i++) {
      await resetData();
      const before = await customer();
      const order = await newOrder('WELCOME10');
      const charge = await startPayment(order);
      await moveDeadlineToPast(order.id);

      await Promise.all([
        jitter().then(() => expireUnpaidOrders(prisma)),
        jitter().then(() => sendWebhook(chargeResultEvent(charge))),
      ]);

      const o = await loadOrder(order.id);
      const after = await customer();
      if (o.paymentStatus === 'paid') {
        // The payment won: the order is sold, nothing was released or refunded.
        expect(o.refund).toBeNull();
        expect(await stockOf('prd_001')).toBe(4);
        expect((await coupon('WELCOME10')).status).toBe('used');
        expect(after.completedOrdersCount).toBe(before.completedOrdersCount + 1);
        expect(after.abandonedOrdersCount).toBe(before.abandonedOrdersCount);
      } else {
        // Expiry won: everything was released and the late payment is being refunded.
        expect(o.paymentStatus).toBe('expired');
        expect(o.refund?.reason).toBe('late_payment_after_expiry');
        expect(await stockOf('prd_001')).toBe(5);
        expect((await coupon('WELCOME10')).status).toBe('available');
        expect(after.completedOrdersCount).toBe(before.completedOrdersCount);
        expect(after.abandonedOrdersCount).toBe(before.abandonedOrdersCount + 1);
      }
    }
  });
});

// ------------------------------------------------------------------ the mock provider

describe('mock provider (worker) end to end', () => {
  let server: App;
  let webhookUrl: string;
  let redis: ReturnType<typeof createRedisConnection>;
  let workerRedis: ReturnType<typeof createRedisConnection>;
  let queues: Queues;

  beforeAll(async () => {
    // A real HTTP server this time, because the worker calls the webhook over the network.
    server = await buildApp();
    await server.listen({ port: 0, host: '127.0.0.1' });
    webhookUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/webhooks/payment-provider`;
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

  it('pays an order: API → outbox → relay → provider → signed webhook → paid', async () => {
    const order = await newOrder();
    const relay = startOutboxRelay({ db: prisma, queues, intervalMs: 50, log: logger });
    const worker = startPaymentsWorker({
      connection: workerRedis,
      webhook: { url: webhookUrl, secret },
      providerDelayMs: 0,
      log: logger,
    });
    try {
      await pay(order.id, 'success');

      await expect
        .poll(async () => (await loadOrder(order.id)).paymentStatus, {
          timeout: 8_000,
          interval: 100,
        })
        .toBe('paid');
    } finally {
      await worker.close();
      await relay.stop();
    }
  });

  it('a delivery the API rejects as wrong is not retried; a network failure is', async () => {
    const order = await newOrder();
    const event = chargeResultEvent(await startPayment(order));

    // Wrong secret → 401 → permanent: BullMQ must not keep retrying.
    await expect(
      deliverWebhook(event, { url: webhookUrl, secret: 'not-the-real-secret-123' }),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    // Nothing listening → ordinary error → retried with backoff.
    const unreachable = deliverWebhook(event, { url: 'http://127.0.0.1:1/webhooks', secret });
    await expect(unreachable).rejects.toThrow();
    await expect(unreachable).rejects.not.toBeInstanceOf(UnrecoverableError);

    // The correct delivery still works afterwards.
    await deliverWebhook(event, { url: webhookUrl, secret });
    expect((await loadOrder(order.id)).paymentStatus).toBe('paid');
  });
});
