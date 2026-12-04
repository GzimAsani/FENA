// Worker process entrypoint: background jobs that must run independently of API requests
// (outbox relay, emails, payment expiry, refunds, mock payment provider). Implemented next.
import { config } from './config.js';
import { prisma } from './db.js';

console.log(`worker started (sweep every ${config.EXPIRY_SWEEP_INTERVAL_SECONDS}s)`);

const shutdown = async () => {
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
