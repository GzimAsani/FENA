import { randomUUID } from 'node:crypto';
import type { Order } from '@fena/shared';
import { buildApp, type App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { seedDatabase } from '../prisma/seed-lib.js';
import { config } from '../src/config.js';
import { chargeResultEvent } from '../src/modules/payments/mock-provider.js';
import { SIGNATURE_HEADER, signWebhook } from '../src/modules/payments/signature.js';

export async function createTestApp(): Promise<App> {
  const app = await buildApp();
  await app.ready();
  return app;
}

/** Shorthand for a JSON POST through app.inject (no network, no port). */
export function postJson(
  app: App,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.inject({ method: 'POST', url, payload: body as Record<string, unknown>, headers });
}

/** POST /orders with a fresh (or given) Idempotency-Key. */
export function placeOrder(app: App, body: unknown, idempotencyKey: string = randomUUID()) {
  return postJson(app, '/orders', body, { 'idempotency-key': idempotencyKey });
}

/**
 * Restores the seed state: deletes all orders and related rows, then resets stock, counters and
 * coupons. Guarded so it can only ever run against a *_test database.
 */
export async function resetData() {
  if (!new URL(process.env['DATABASE_URL']!).pathname.endsWith('_test')) {
    throw new Error('resetData() may only run against a *_test database');
  }
  await prisma.$executeRawUnsafe(`
    TRUNCATE "OrderEvent", "OrderLine", "PaymentAttempt", "Refund", "Notification", "Order",
             "OutboxEvent", "IdempotencyKey", "ProcessedWebhookEvent"
    RESTART IDENTITY CASCADE`);
  await seedDatabase(prisma);
}

export const errorCode = (res: { json: () => unknown }) =>
  (res.json() as { error: { code: string } }).error.code;

/**
 * Pays an order the way production does: start a payment, then deliver the provider's signed
 * "charge succeeded" webhook. Returns the paid order.
 */
export async function payOrder(app: App, orderId: string): Promise<Order> {
  const started = await postJson(
    app,
    `/orders/${orderId}/payments`,
    { simulate: 'success' },
    { 'idempotency-key': randomUUID() },
  );
  if (started.statusCode !== 202) throw new Error(`payment not started: ${started.body}`);
  const attempt = (started.json() as Order).paymentAttempts.at(-1)!;
  const body = JSON.stringify(
    chargeResultEvent({
      paymentAttemptId: attempt.id,
      orderId,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      simulate: 'success',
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
  if (res.statusCode !== 200) throw new Error(`webhook rejected: ${res.body}`);
  return (await app.inject({ method: 'GET', url: `/orders/${orderId}` })).json() as Order;
}
