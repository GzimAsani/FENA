// Outbox relay: moves unpublished outbox rows into BullMQ queues. Runs in the worker process.
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../db.js';
import type { Queues } from '../queue/queues.js';
import { OUTBOX_ROUTES } from './outbox.js';

type Db = typeof PrismaClientInstance;

/** After this many failed attempts an event is left for a human (it shows in monitoring). */
export const MAX_RELAY_ATTEMPTS = 20;

/**
 * BullMQ waits indefinitely for Redis to (re)connect, so an unreachable Redis would block the relay
 * while it holds row locks. Each add gets a time limit instead.
 */
export const QUEUE_ADD_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

interface OutboxRow {
  id: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface RelayResult {
  published: number;
  failed: number;
  /** true when the batch was full, so more events are probably waiting */
  full: boolean;
}

/**
 * Publishes one batch.
 * - `FOR UPDATE SKIP LOCKED`: several worker instances can relay at the same time; each takes
 *   different rows instead of waiting for (or duplicating) another instance's batch.
 * - The BullMQ job id is the outbox event id. If we crash after adding the job but before marking
 *   the row as published, the next run adds it again and BullMQ ignores the duplicate id.
 *   Delivery is "at least once" into the queue, and "exactly once" per job id.
 */
export async function relayOutboxBatch(
  db: Db,
  queues: Queues,
  batchSize = 50,
): Promise<RelayResult> {
  return db.$transaction(
    async (tx) => {
      // Raw SQL: Prisma has no API for row locking. Columns are listed explicitly.
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT "id", "type", "payload"
        FROM "OutboxEvent"
        WHERE "publishedAt" IS NULL AND "attempts" < ${MAX_RELAY_ATTEMPTS}
        ORDER BY "createdAt"
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED`;

      const published: string[] = [];
      let failed = 0;

      const recordFailure = async (id: string, err: unknown) => {
        failed++;
        await tx.outboxEvent.update({
          where: { id },
          data: { attempts: { increment: 1 }, lastError: String(err).slice(0, 1000) },
        });
      };

      for (const row of rows) {
        const route = OUTBOX_ROUTES[row.type as keyof typeof OUTBOX_ROUTES];
        if (!route) {
          // A problem with this event only: record it and carry on with the others.
          await recordFailure(row.id, `No queue route for outbox event type "${row.type}"`);
          continue;
        }
        try {
          // If this times out but the add still lands in Redis later, the next run adds the
          // same job id again and BullMQ ignores the duplicate.
          await withTimeout(
            queues[route.queue].add(route.jobName, row.payload, { jobId: row.id }),
            QUEUE_ADD_TIMEOUT_MS,
            'Adding job to Redis',
          );
          published.push(row.id);
        } catch (err) {
          // Redis is most likely unavailable: the rest of the batch would fail the same way.
          await recordFailure(row.id, err);
          break;
        }
      }

      if (published.length > 0) {
        await tx.outboxEvent.updateMany({
          where: { id: { in: published } },
          data: { publishedAt: new Date() },
        });
      }
      return { published: published.length, failed, full: rows.length === batchSize };
    },
    { timeout: 15_000 },
  );
}

/**
 * Polls the outbox every `intervalMs` (immediately again while batches are full).
 * Returns a `stop()` that waits for the batch in progress, for graceful shutdown.
 */
export function startOutboxRelay(opts: {
  db: Db;
  queues: Queues;
  intervalMs: number;
  log: Logger;
}) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();

  const tick = () => {
    inFlight = (async () => {
      let again = false;
      try {
        const result = await relayOutboxBatch(opts.db, opts.queues);
        if (result.published || result.failed) opts.log.info(result, 'outbox relayed');
        again = result.full;
      } catch (err) {
        opts.log.error({ err }, 'outbox relay failed; will retry'); // e.g. database unavailable
      }
      if (!stopped) timer = setTimeout(tick, again ? 0 : opts.intervalMs);
    })();
  };
  tick();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}
