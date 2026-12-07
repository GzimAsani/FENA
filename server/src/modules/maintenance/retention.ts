// Retention: records that only matter for a while are deleted, so the tables don't grow forever.
import type { prisma as PrismaClientInstance } from '../../db.js';

type Db = typeof PrismaClientInstance;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** How long each kind of record is kept, and why that is long enough. */
export const RETENTION_MS = {
  /** Clients retry a request within seconds or minutes, never a day later. */
  idempotencyKeys: 24 * HOUR,
  /** Must outlast the provider's webhook retries (Stripe: up to 3 days), or a late repeat would be applied again. */
  processedWebhookEvents: 30 * DAY,
  /** Already in the queue; kept a week to investigate "was this email ever queued?". */
  publishedOutboxEvents: 7 * DAY,
};

export interface RetentionResult {
  idempotencyKeys: number;
  processedWebhookEvents: number;
  publishedOutboxEvents: number;
}

/**
 * Deletes what is past its retention. Outbox rows that were never published (relaying failed) are
 * kept: they are work a human has to look at.
 */
export async function deleteExpiredRecords(db: Db, now = new Date()): Promise<RetentionResult> {
  const before = (ms: number) => new Date(now.getTime() - ms);

  const [keys, events, outbox] = await Promise.all([
    db.idempotencyKey.deleteMany({
      where: { createdAt: { lt: before(RETENTION_MS.idempotencyKeys) } },
    }),
    db.processedWebhookEvent.deleteMany({
      where: { processedAt: { lt: before(RETENTION_MS.processedWebhookEvents) } },
    }),
    db.outboxEvent.deleteMany({
      where: { publishedAt: { not: null, lt: before(RETENTION_MS.publishedOutboxEvents) } },
    }),
  ]);
  return {
    idempotencyKeys: keys.count,
    processedWebhookEvents: events.count,
    publishedOutboxEvents: outbox.count,
  };
}
