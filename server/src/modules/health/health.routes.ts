import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { prisma } from '../../db.js';

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  // Liveness: the process is up. A load balancer restarts the instance if this fails.
  app.get(
    '/health',
    { schema: { tags: ['ops'], response: { 200: z.object({ status: z.literal('ok') }) } } },
    async () => ({ status: 'ok' as const }),
  );

  // Readiness: dependencies are reachable. A load balancer stops sending traffic if this fails.
  app.get(
    '/ready',
    { schema: { tags: ['ops'], response: { 200: z.object({ status: z.literal('ready') }) } } },
    async () => {
      await prisma.$queryRaw`SELECT 1`;
      return { status: 'ready' as const };
    },
  );
};
