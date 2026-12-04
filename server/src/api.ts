// API process entrypoint. Stateless: any number of instances can run behind a load balancer.
import Fastify from 'fastify';
import { config } from './config.js';
import { prisma } from './db.js';

const app = Fastify({
  logger: config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : true,
});

app.get('/health', async () => ({ status: 'ok' }));

app.get('/ready', async (_req, reply) => {
  await prisma.$queryRaw`SELECT 1`;
  return reply.send({ status: 'ready' });
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.API_PORT, host: '0.0.0.0' });
