// Scheduled housekeeping jobs, processed from the "maintenance" queue.
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { prisma as PrismaClientInstance } from '../db.js';
import { deleteExpiredRecords } from '../modules/maintenance/retention.js';
import { expireUnpaidOrders } from '../modules/orders/expiry.js';
import type { ProviderStatusLookup } from '../modules/payments/mock-provider.js';
import { reconcileProviderResults } from '../modules/payments/reconciliation.js';
import type { Queues } from '../queue/queues.js';

export const EXPIRE_UNPAID_ORDERS = 'expire-unpaid-orders';
export const RECONCILE_PROVIDER_RESULTS = 'reconcile-provider-results';
export const DELETE_EXPIRED_RECORDS = 'delete-expired-records';

/** Every minute: ask the provider about results that never arrived. */
const RECONCILE_EVERY_MS = 60_000;
/** Daily at 03:00 UTC, a quiet hour. */
const RETENTION_CRON = '0 3 * * *';

/**
 * Registers the repeating jobs (expiry, reconciliation, retention) and starts processing the
 * maintenance queue. Each scheduler is identified by name, so however many worker instances call
 * this, there is one schedule per job and each run is processed by exactly one instance.
 */
export async function startMaintenanceWorker(opts: {
  db: typeof PrismaClientInstance;
  queues: Queues;
  connection: Redis;
  expirySweepEveryMs: number;
  paymentProvider: ProviderStatusLookup;
  log: Logger;
}): Promise<Worker> {
  // A failed run is not retried: the next scheduled run does the same work anyway.
  const runOnce = { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } };
  const maintenance = opts.queues.maintenance;
  await maintenance.upsertJobScheduler(
    EXPIRE_UNPAID_ORDERS,
    { every: opts.expirySweepEveryMs },
    { name: EXPIRE_UNPAID_ORDERS, opts: runOnce },
  );
  await maintenance.upsertJobScheduler(
    RECONCILE_PROVIDER_RESULTS,
    { every: RECONCILE_EVERY_MS },
    { name: RECONCILE_PROVIDER_RESULTS, opts: runOnce },
  );
  await maintenance.upsertJobScheduler(
    DELETE_EXPIRED_RECORDS,
    { pattern: RETENTION_CRON, tz: 'UTC' },
    { name: DELETE_EXPIRED_RECORDS, opts: runOnce },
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
        case RECONCILE_PROVIDER_RESULTS: {
          const result = await reconcileProviderResults(opts.db, opts.paymentProvider, {
            log: opts.log,
          });
          // Every reconciled result means a webhook went missing: worth a look (and an alert).
          if (result.charges || result.refunds || result.failed) {
            opts.log.warn(result, 'reconciled provider results that never arrived');
          }
          return result;
        }
        case DELETE_EXPIRED_RECORDS: {
          const result = await deleteExpiredRecords(opts.db);
          opts.log.info(result, 'deleted records past their retention');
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
