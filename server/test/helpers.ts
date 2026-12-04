import { randomUUID } from 'node:crypto';
import { buildApp, type App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { seedDatabase } from '../prisma/seed-lib.js';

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
