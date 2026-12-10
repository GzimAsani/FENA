// Reconciliation: payment and refund results that never arrived. If our API was down for longer
// than the provider kept retrying, or a job was lost, an attempt would stay "processing" (and block
// new payments) until the order expired. Instead, the worker asks the provider for the result.
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../../db.js';
import type { SimulatedOutcome } from '@fena/shared';
import type { ProviderStatusLookup } from './mock-provider.js';
import { processProviderEvent } from './webhook-handler.js';

type Db = typeof PrismaClientInstance;

/** A result is "missing" once it is this late; the mock provider normally answers in ~1.5 s. */
export const RECONCILE_AFTER_MS = 2 * 60 * 1000;

export interface ReconcileResult {
  charges: number;
  refunds: number;
  stillProcessing: number;
  failed: number;
}

/**
 * Applies the provider's answer through the same code as a webhook: the event id is processed once,
 * the amount and currency must match, and a late success on an expired order is refunded. So a
 * result found here and later also delivered by webhook (or found twice) changes nothing the second
 * time.
 */
export async function reconcileProviderResults(
  db: Db,
  provider: ProviderStatusLookup,
  opts: { now?: Date; olderThanMs?: number; batchSize?: number; log?: Logger } = {},
): Promise<ReconcileResult> {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - (opts.olderThanMs ?? RECONCILE_AFTER_MS));
  const take = opts.batchSize ?? 100;
  const result: ReconcileResult = { charges: 0, refunds: 0, stillProcessing: 0, failed: 0 };

  const stuckAttempts = await db.paymentAttempt.findMany({
    where: { status: 'processing', createdAt: { lte: cutoff } },
    orderBy: { createdAt: 'asc' },
    take,
  });
  for (const attempt of stuckAttempts) {
    try {
      const event = await provider.chargeResult({
        paymentAttemptId: attempt.id,
        orderId: attempt.orderId,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        simulate: attempt.simulatedOutcome as SimulatedOutcome,
      });
      if (!event) {
        result.stillProcessing++;
        continue;
      }
      await processProviderEvent(db, event, now);
      result.charges++;
    } catch (err) {
      result.failed++;
      opts.log?.error({ err, paymentAttemptId: attempt.id }, 'could not reconcile payment attempt');
    }
  }

  const stuckRefunds = await db.refund.findMany({
    where: { status: 'pending', createdAt: { lte: cutoff } },
    orderBy: { createdAt: 'asc' },
    take,
  });
  for (const refund of stuckRefunds) {
    try {
      const event = await provider.refundResult({
        refundId: refund.id,
        orderId: refund.orderId,
        amountMinor: refund.amountMinor,
        currency: refund.currency,
      });
      if (!event) {
        result.stillProcessing++;
        continue;
      }
      await processProviderEvent(db, event, now);
      result.refunds++;
    } catch (err) {
      result.failed++;
      opts.log?.error({ err, refundId: refund.id }, 'could not reconcile refund');
    }
  }

  return result;
}
