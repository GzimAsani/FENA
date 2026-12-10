// Worker process entrypoint: work that must happen independently of API requests.
// Several instances can run side by side (SKIP LOCKED in the relay, BullMQ job locks in workers).
import { config } from './config.js';
import { startMaintenanceWorker } from './jobs/maintenance.worker.js';
import { startNotificationsWorker } from './jobs/notifications.worker.js';
import { startPaymentsWorker } from './jobs/payments.worker.js';
import { prisma } from './db.js';
import { logger } from './lib/logger.js';
import { createSmtpMailer, withSimulatedFailures } from './modules/notifications/mailer.js';
import { startOutboxRelay } from './outbox/relay.js';
import { closeQueues, createQueues } from './queue/queues.js';
import { createRedisConnection } from './queue/redis.js';
import { mockProviderStatus } from './modules/payments/mock-provider.js';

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
  paymentProvider: mockProviderStatus,
  log: log.child({ component: 'maintenance' }),
});
const paymentsWorker = startPaymentsWorker({
  connection: workerConnection,
  webhook: { url: config.PAYMENT_WEBHOOK_URL, secret: config.PAYMENT_WEBHOOK_SECRET },
  providerDelayMs: config.PAYMENT_PROVIDER_DELAY_MS,
  log: log.child({ component: 'mock-payment-provider' }),
});
const notificationsWorker = startNotificationsWorker({
  db: prisma,
  connection: workerConnection,
  mailer: withSimulatedFailures(
    createSmtpMailer({ host: config.SMTP_HOST, port: config.SMTP_PORT, from: config.EMAIL_FROM }),
    config.EMAIL_FAILURE_RATE,
  ),
  log: log.child({ component: 'notifications' }),
});

log.info(
  {
    outboxPollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
    expirySweepIntervalSeconds: config.EXPIRY_SWEEP_INTERVAL_SECONDS,
    orderPaymentTtlSeconds: config.ORDER_PAYMENT_TTL_SECONDS,
    emailFailureRate: config.EMAIL_FAILURE_RATE,
  },
  'worker started',
);

// Graceful shutdown: finish the current batch/jobs, then close connections.
let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'worker shutting down');
  // Wait for the jobs in progress
  await Promise.all([
    maintenanceWorker.close(),
    paymentsWorker.close(),
    notificationsWorker.close(),
  ]);
  await relay.stop();
  await closeQueues(queues);
  workerConnection.disconnect();
  producerConnection.disconnect();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
