// API process entrypoint. Stateless: any number of instances can run behind a load balancer.
import { buildApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';

const app = await buildApp({
  logger: config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : true,
});

// Graceful shutdown: stop accepting requests, finish in-flight ones, then close the DB pool.
const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.API_PORT, host: '0.0.0.0' });
