// Processes the "payments" queue: requests to the (mock) payment provider.
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  chargeResultEvent,
  deliverWebhook,
  refundResultEvent,
  type WebhookTarget,
} from '../modules/payments/mock-provider.js';
import type { ChargeRequest, RefundRequest } from '../modules/payments/provider-events.js';

export const PROVIDER_CHARGE = 'provider-charge';
export const PROVIDER_REFUND = 'provider-refund';

/**
 * The job is "the provider is working on it". Failures (our API down, a timeout) are retried with
 * exponential backoff (defaultJobOptions in queue/queues.ts), resending the same event id each time.
 */
export function startPaymentsWorker(opts: {
  connection: Redis;
  webhook: WebhookTarget;
  /** How long the fake provider "takes" before answering (first try only). */
  providerDelayMs: number;
  log: Logger;
}): Worker {
  const worker = new Worker(
    'payments',
    async (job) => {
      if (job.attemptsMade === 0 && opts.providerDelayMs > 0) await sleep(opts.providerDelayMs);

      switch (job.name) {
        case PROVIDER_CHARGE: {
          const event = chargeResultEvent(job.data as ChargeRequest);
          await deliverWebhook(event, opts.webhook);
          return { eventId: event.id, type: event.type };
        }
        case PROVIDER_REFUND: {
          const event = refundResultEvent(job.data as RefundRequest);
          await deliverWebhook(event, opts.webhook);
          return { eventId: event.id, type: event.type };
        }
        default:
          throw new Error(`Unknown payments job "${job.name}"`);
      }
    },
    { connection: opts.connection, concurrency: 10 },
  );
  worker.on('failed', (job, err) =>
    opts.log.warn(
      { err, job: job?.name, jobId: job?.id, attemptsMade: job?.attemptsMade },
      'payment provider job failed',
    ),
  );
  return worker;
}
