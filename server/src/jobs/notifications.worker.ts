// Processes the "notifications" queue: customer emails.
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../db.js';
import type { Mailer } from '../modules/notifications/mailer.js';
import { sendOrderConfirmation } from '../modules/notifications/notifications.service.js';

export const SEND_ORDER_CONFIRMATION = 'send-order-confirmation';

/**
 * Retries come from defaultJobOptions (queue/queues.ts): 8 attempts with exponential backoff
 * (5 s, 10 s, 20 s, …, about 10 minutes in total). A mail server that is down for a few minutes
 * therefore delays the email, but does not lose it.
 */
export function startNotificationsWorker(opts: {
  db: typeof PrismaClientInstance;
  connection: Redis;
  mailer: Mailer;
  log: Logger;
}): Worker {
  const worker = new Worker(
    'notifications',
    async (job) => {
      switch (job.name) {
        case SEND_ORDER_CONFIRMATION: {
          const { orderId } = job.data as { orderId: string };
          const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
          const result = await sendOrderConfirmation(opts.db, opts.mailer, orderId, {
            finalAttempt,
          });
          opts.log.info({ orderId, result, attempt: job.attemptsMade + 1 }, 'order confirmation');
          return { result };
        }
        default:
          throw new Error(`Unknown notifications job "${job.name}"`);
      }
    },
    { connection: opts.connection, concurrency: 5 },
  );
  worker.on('failed', (job, err) =>
    opts.log.warn(
      { err: err.message, job: job?.name, jobId: job?.id, attemptsMade: job?.attemptsMade },
      'notification job failed',
    ),
  );
  return worker;
}
