// Worker process entrypoint: work that must happen independently of API requests.
// Several instances can run side by side (SKIP LOCKED in the relay, BullMQ job locks in workers).
import { config } from './config.js';
import { startMaintenanceWorker } from './jobs/maintenance.worker.js';
import { prisma } from './db.js';
import { logger } from './lib/logger.js';
import { startOutboxRelay } from './outbox/relay.js';
import { closeQueues, createQueues } from './queue/queues.js';
import { createRedisConnection } from './queue/redis.js';

const log = logger.child({ process: 'worker' });

const producerConnection = createRedisConnection('producer');
const workerConnection = createRedisConnection('worker');
const queues = createQueues(producerConnection);

const relay = startOutboxRelay({
  db: prisma,
  queues,
  intervalMs: config.OUTBOX_POLL_INTERVAL_MS,
  log: log.child({ component: 'outbox-relay' }),
});
const maintenanceWorker = await startMaintenanceWorker({
  db: prisma,
  queues,
  connection: workerConnection,
  expirySweepEveryMs: config.EXPIRY_SWEEP_INTERVAL_SECONDS * 1000,
  log: log.child({ component: 'maintenance' }),
});
// Job processors for payments and emails are registered here in the next PRs.

log.info(
  {
    outboxPollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
    expirySweepIntervalSeconds: config.EXPIRY_SWEEP_INTERVAL_SECONDS,
    orderPaymentTtlSeconds: config.ORDER_PAYMENT_TTL_SECONDS,
  },
  'worker started',
);

// Graceful shutdown: finish the current batch/jobs, then close connections.
let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'worker shutting down');
  await maintenanceWorker.close(); // waits for the job in progress
  await relay.stop();
  await closeQueues(queues);
  workerConnection.disconnect();
  producerConnection.disconnect();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
