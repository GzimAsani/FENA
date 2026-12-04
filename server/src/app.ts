// Builds the Fastify app without starting it: api.ts calls listen(), tests call app.inject().
import Fastify, { type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { config } from './config.js';
import { errorHandler } from './lib/error-handler.js';
import { healthRoutes } from './modules/health/health.routes.js';
import { customerRoutes } from './modules/customers/customers.routes.js';
import { productRoutes } from './modules/products/products.routes.js';
import { orderRoutes } from './modules/orders/orders.routes.js';

export async function buildApp(options: { logger?: FastifyServerOptions['logger'] } = {}) {
  const app = Fastify({ logger: options.logger ?? false }).withTypeProvider<ZodTypeProvider>();

  // zod schemas validate requests and serialise responses
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({
      error: { code: 'ROUTE_NOT_FOUND', message: `No route for ${req.method} ${req.url}` },
    }),
  );

  await app.register(cors, { origin: config.WEB_ORIGIN });

  // OpenAPI spec generated from the same zod schemas; UI at /docs, JSON at /docs/json
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Fena Shop: Orders API',
        description: 'Orders module: catalogue, quotes, orders, payments and refunds.',
        version: '1.0.0',
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  await app.register(healthRoutes);
  await app.register(customerRoutes);
  await app.register(productRoutes);
  await app.register(orderRoutes);

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
