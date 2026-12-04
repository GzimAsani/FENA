// Scheduled housekeeping jobs, processed from the "maintenance" queue.
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../db.js';
import { expireUnpaidOrders } from '../modules/orders/expiry.js';
import type { Queues } from '../queue/queues.js';

export const EXPIRE_UNPAID_ORDERS = 'expire-unpaid-orders';

/**
 * Registers the repeating expiry job and starts processing the maintenance queue.
 * The scheduler is identified by name, so however many worker instances call this, there is one
 * schedule and each run is processed by exactly one instance.
 */
export async function startMaintenanceWorker(opts: {
  db: typeof PrismaClientInstance;
  queues: Queues;
  connection: Redis;
  expirySweepEveryMs: number;
  log: Logger;
}): Promise<Worker> {
  await opts.queues.maintenance.upsertJobScheduler(
    EXPIRE_UNPAID_ORDERS,
    { every: opts.expirySweepEveryMs },
    {
      name: EXPIRE_UNPAID_ORDERS,
      // A failed sweep is not retried: the next scheduled run does the same work anyway.
      opts: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } },
    },
  );

  const worker = new Worker(
    'maintenance',
    async (job) => {
      switch (job.name) {
        case EXPIRE_UNPAID_ORDERS: {
          const result = await expireUnpaidOrders(opts.db, { log: opts.log });
          if (result.expired || result.failed) opts.log.info(result, 'expired unpaid orders');
          return result;
        }
        default:
          throw new Error(`Unknown maintenance job "${job.name}"`);
      }
    },
    { connection: opts.connection, concurrency: 1 },
  );
  worker.on('failed', (job, err) =>
    opts.log.error({ err, job: job?.name }, 'maintenance job failed'),
  );
  return worker;
}
