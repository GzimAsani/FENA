import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ErrorResponse,
  IdempotencyHeaders,
  Order,
  OrderIdParams,
  StartPaymentRequest,
} from '@fena/shared';
import { prisma } from '../../db.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { startPayment } from './payments.service.js';

export const paymentRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/orders/:orderId/payments',
    {
      schema: {
        tags: ['payments'],
        summary: 'Start a payment (asynchronous: the result arrives by provider webhook)',
        description:
          'Requires an Idempotency-Key header. Returns 202 with the order: the new payment ' +
          'attempt is `processing`. Poll GET /orders/{orderId} until the attempt succeeds or ' +
          'fails. `simulate` tells the mock provider what to answer.',
        headers: IdempotencyHeaders,
        params: OrderIdParams,
        body: StartPaymentRequest,
        response: { 202: Order, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { orderId } = req.params;
      const result = await withIdempotency({
        db: prisma,
        scope: `POST /orders/${orderId}/payments`,
        key: req.headers['idempotency-key'],
        requestBody: req.body,
        work: async (tx) => ({
          statusCode: 202,
          body: await startPayment(tx, orderId, req.body.simulate),
        }),
      });
      // A replay returns the order as it was when the payment started; GET /orders/:id is current.
      return reply
        .code(202)
        .header('idempotent-replayed', String(result.replayed))
        .send(result.body);
    },
  );
};
