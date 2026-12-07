import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponse, IdempotencyHeaders, Order, OrderIdParams } from '@fena/shared';
import { prisma } from '../../db.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { requestRefund } from './refunds.service.js';

export const refundRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/orders/:orderId/refund',
    {
      schema: {
        tags: ['refunds'],
        summary: 'Request a full refund of a paid order (asynchronous)',
        description:
          'Requires an Idempotency-Key header and no body. Returns 202 with the order in ' +
          '`refund_pending`; the provider confirms by webhook and the order becomes `refunded`. ' +
          '409 ORDER_NOT_REFUNDABLE unless the order is paid; 409 REFUND_ALREADY_REQUESTED for a ' +
          'second request.',
        headers: IdempotencyHeaders,
        params: OrderIdParams,
        response: { 202: Order, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { orderId } = req.params;
      const result = await withIdempotency({
        db: prisma,
        scope: `POST /orders/${orderId}/refund`,
        key: req.headers['idempotency-key'],
        requestBody: {}, // no body: the key alone identifies the request
        work: async (tx) => ({ statusCode: 202, body: await requestRefund(tx, orderId) }),
      });
      return reply
        .code(202)
        .header('idempotent-replayed', String(result.replayed))
        .send(result.body);
    },
  );
};
