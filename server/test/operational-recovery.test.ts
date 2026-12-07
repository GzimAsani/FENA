// Operational recovery: payment and refund results that never arrived are fetched from the
// provider (reconciliation), and records past their retention are deleted.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import type { App } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { deleteExpiredRecords, RETENTION_MS } from '../src/modules/maintenance/retention.js';
import { expireUnpaidOrders } from '../src/modules/orders/expiry.js';
import {
  chargeResultEvent,
  mockProviderStatus,
  type ProviderStatusLookup,
} from '../src/modules/payments/mock-provider.js';
import {
  RECONCILE_AFTER_MS,
  reconcileProviderResults,
} from '../src/modules/payments/reconciliation.js';
import { SIGNATURE_HEADER, signWebhook } from '../src/modules/payments/signature.js';
import { createTestApp, payOrder, placeOrder, postJson, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const later = (ms: number) => new Date(Date.now() + ms);
/** Reconciliation as it would run once the result is overdue. */
const reconcileOverdue = (provider: ProviderStatusLookup = mockProviderStatus) =>
  reconcileProviderResults(prisma, provider, { now: later(RECONCILE_AFTER_MS + 1000) });

async function newOrder(): Promise<Order> {
  const res = await placeOrder(app, {
    email: 'alice@example.com',
    items: [{ productId: 'prd_001', quantity: 1 }],
    couponCode: 'WELCOME10',
  });
  expect(res.statusCode).toBe(201);
  return res.json() as Order;
}

/** Starts a payment whose result never arrives (no worker is running in these tests). */
async function startPayment(order: Order, simulate: 'success' | 'failure' = 'success') {
  const res = await postJson(
    app,
    `/orders/${order.id}/payments`,
    { simulate },
    { 'idempotency-key': randomUUID() },
  );
  expect(res.statusCode).toBe(202);
  return (res.json() as Order).paymentAttempts.at(-1)!;
}

const loadOrder = (id: string) =>
  prisma.order.findUniqueOrThrow({
    where: { id },
    include: { paymentAttempts: true, refund: true, notifications: true },
  });

describe('reconciliation: results that never arrived', () => {
  it('pays an order whose payment result never arrived, once', async () => {
    const order = await newOrder();
    await startPayment(order);

    expect(await reconcileOverdue()).toMatchObject({ charges: 1, refunds: 0, failed: 0 });

    const paid = await loadOrder(order.id);
    expect(paid).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
    expect(paid.paymentAttempts[0]?.status).toBe('succeeded');
    expect(paid.notifications).toHaveLength(1); // the confirmation email is on its way
    // The next run finds nothing left to do.
    expect(await reconcileOverdue()).toMatchObject({ charges: 0, refunds: 0 });
  });

  it('leaves results alone that are not overdue yet', async () => {
    const order = await newOrder();
    await startPayment(order);

    const early = await reconcileProviderResults(prisma, mockProviderStatus, {
      now: later(RECONCILE_AFTER_MS - 5000),
    });

    expect(early.charges).toBe(0);
    expect((await loadOrder(order.id)).paymentAttempts[0]?.status).toBe('processing');
  });

  it('applies a declined result, so the customer can pay again', async () => {
    const order = await newOrder();
    await startPayment(order, 'failure');

    await reconcileOverdue();

    const declined = await loadOrder(order.id);
    expect(declined.paymentStatus).toBe('pending');
    expect(declined.paymentAttempts[0]?.status).toBe('failed');
    await startPayment(order); // no longer blocked by a "processing" attempt
  });

  it('ignores the real webhook if it still arrives after reconciliation', async () => {
    const order = await newOrder();
    const attempt = await startPayment(order);
    const completedBefore = (await prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } }))
      .completedOrdersCount;
    await reconcileOverdue();

    const body = JSON.stringify(
      chargeResultEvent({
        paymentAttemptId: attempt.id,
        orderId: order.id,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        simulate: 'success',
      }),
    );
    const late = await app.inject({
      method: 'POST',
      url: '/webhooks/payment-provider',
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: signWebhook(config.PAYMENT_WEBHOOK_SECRET, body),
      },
      payload: body,
    });

    expect(late.json()).toEqual({ received: true, duplicate: true });
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: 'cus_001' } });
    expect(customer.completedOrdersCount).toBe(completedBefore + 1); // counted once
  });

  it('refunds a payment it finds for an order that expired in the meantime', async () => {
    const order = await newOrder();
    await startPayment(order);
    await prisma.order.update({
      where: { id: order.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expireUnpaidOrders(prisma);

    await reconcileOverdue();

    const late = await loadOrder(order.id);
    expect(late.paymentStatus).toBe('expired'); // never both paid and expired
    expect(late.refund).toMatchObject({ reason: 'late_payment_after_expiry', status: 'pending' });
  });

  it('completes a refund whose confirmation never arrived', async () => {
    const order = await payOrder(app, (await newOrder()).id);
    const res = await app.inject({
      method: 'POST',
      url: `/orders/${order.id}/refund`,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(res.statusCode).toBe(202);

    expect(await reconcileOverdue()).toMatchObject({ refunds: 1, failed: 0 });

    expect(await loadOrder(order.id)).toMatchObject({
      paymentStatus: 'refunded',
      status: 'refunded',
    });
  });

  it('waits when the provider is still working on it', async () => {
    const order = await newOrder();
    await startPayment(order);
    const stillWorking: ProviderStatusLookup = {
      chargeResult: async () => null,
      refundResult: async () => null,
    };

    expect(await reconcileOverdue(stillWorking)).toMatchObject({ charges: 0, stillProcessing: 1 });
    expect((await loadOrder(order.id)).paymentAttempts[0]?.status).toBe('processing');
  });
});

describe('retention: records past their retention are deleted', () => {
  it('deletes old idempotency keys, processed webhook ids and published outbox rows, and nothing else', async () => {
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const minute = 60_000;

    await prisma.idempotencyKey.createMany({
      data: [
        {
          scope: 'POST /orders',
          key: 'old',
          requestHash: 'h',
          createdAt: ago(RETENTION_MS.idempotencyKeys + minute),
        },
        {
          scope: 'POST /orders',
          key: 'new',
          requestHash: 'h',
          createdAt: ago(RETENTION_MS.idempotencyKeys - minute),
        },
      ],
    });
    await prisma.processedWebhookEvent.createMany({
      data: [
        {
          eventId: 'evt_old',
          type: 'charge.succeeded',
          processedAt: ago(RETENTION_MS.processedWebhookEvents + minute),
        },
        {
          eventId: 'evt_new',
          type: 'charge.succeeded',
          processedAt: ago(RETENTION_MS.processedWebhookEvents - minute),
        },
      ],
    });
    const old = ago(RETENTION_MS.publishedOutboxEvents + minute);
    await prisma.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(),
          type: 'order.paid',
          aggregateId: 'a',
          payload: {},
          createdAt: old,
          publishedAt: old,
        },
        {
          id: randomUUID(),
          type: 'order.paid',
          aggregateId: 'recent',
          payload: {},
          publishedAt: ago(minute),
        },
        // Never published (relaying failed): kept for a human, however old.
        {
          id: randomUUID(),
          type: 'order.paid',
          aggregateId: 'failed',
          payload: {},
          createdAt: old,
          attempts: 20,
        },
      ],
    });

    const result = await deleteExpiredRecords(prisma, now);

    expect(result).toEqual({
      idempotencyKeys: 1,
      processedWebhookEvents: 1,
      publishedOutboxEvents: 1,
    });
    expect((await prisma.idempotencyKey.findMany()).map((k) => k.key)).toEqual(['new']);
    expect((await prisma.processedWebhookEvent.findMany()).map((e) => e.eventId)).toEqual([
      'evt_new',
    ]);
    expect((await prisma.outboxEvent.findMany()).map((e) => e.aggregateId).sort()).toEqual([
      'failed',
      'recent',
    ]);
  });
});
