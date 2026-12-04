// Worker process entrypoint: work that must happen independently of API requests.
// Several instances can run side by side (SKIP LOCKED in the relay, BullMQ job locks in workers).
import { config } from './config.js';
import { prisma } from './db.js';
import { logger } from './lib/logger.js';
import { startOutboxRelay } from './outbox/relay.js';
import { closeQueues, createQueues } from './queue/queues.js';
import { createRedisConnection } from './queue/redis.js';

const log = logger.child({ process: 'worker' });

const producerConnection = createRedisConnection('producer');
const queues = createQueues(producerConnection);

const relay = startOutboxRelay({
  db: prisma,
  queues,
  intervalMs: config.OUTBOX_POLL_INTERVAL_MS,
  log: log.child({ component: 'outbox-relay' }),
});
// Job processors (payment provider, emails, expiry) are registered here in the next PRs.

log.info({ outboxPollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS }, 'worker started');

// Graceful shutdown: finish the current batch/jobs, then close connections.
let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'worker shutting down');
  await relay.stop();
  await closeQueues(queues);
  producerConnection.disconnect();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
