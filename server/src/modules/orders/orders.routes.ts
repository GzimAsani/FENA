import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  CreateOrderRequest,
  CustomerIdParams,
  ErrorResponse,
  IdempotencyHeaders,
  Order,
  OrderIdParams,
  OrderListResponse,
  QuoteRequest,
  QuoteResponse,
} from '@fena/shared';
import { prisma } from '../../db.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { cancelOrder } from './cancel.js';
import { createOrder, getOrder, listCustomerOrders } from './orders.service.js';
import { prepareOrder } from './prepare-order.js';

export const orderRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/orders/quote',
    {
      schema: {
        tags: ['orders'],
        summary: 'Price a cart without creating an order (no stock or coupon is reserved)',
        body: QuoteRequest,
        response: { 200: QuoteResponse, 400: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => {
      const { priced } = await prepareOrder(prisma, req.body);
      return priced;
    },
  );

  app.post(
    '/orders',
    {
      schema: {
        tags: ['orders'],
        summary: 'Create an order: reserves stock and coupon; unpaid orders expire',
        description:
          'Requires an Idempotency-Key header. Repeating a request with the same key and body ' +
          'returns the original order (header Idempotent-Replayed: true) instead of creating another.',
        headers: IdempotencyHeaders,
        body: CreateOrderRequest,
        response: { 201: Order, 400: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req, reply) => {
      const result = await withIdempotency({
        db: prisma,
        scope: 'POST /orders',
        key: req.headers['idempotency-key'],
        requestBody: req.body,
        work: async (tx) => ({ statusCode: 201, body: await createOrder(tx, req.body) }),
      });
      // Only successful results are stored, so an original and a replay are both 201.
      return reply
        .code(201)
        .header('idempotent-replayed', String(result.replayed))
        .send(result.body);
    },
  );

  app.post(
    '/orders/:orderId/cancel',
    {
      schema: {
        tags: ['orders'],
        summary: 'Cancel an order that is awaiting payment',
        description:
          'Requires an Idempotency-Key header and no body. Releases the stock and the coupon at ' +
          'once. 409 ORDER_NOT_CANCELLABLE unless the order awaits payment; 409 ' +
          'PAYMENT_IN_PROGRESS while a payment is being processed.',
        headers: IdempotencyHeaders,
        params: OrderIdParams,
        response: { 200: Order, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { orderId } = req.params;
      const result = await withIdempotency({
        db: prisma,
        scope: `POST /orders/${orderId}/cancel`,
        key: req.headers['idempotency-key'],
        requestBody: {}, // no body: the key alone identifies the request
        work: async (tx) => ({ statusCode: 200, body: await cancelOrder(tx, orderId) }),
      });
      return reply
        .code(200)
        .header('idempotent-replayed', String(result.replayed))
        .send(result.body);
    },
  );

  // The two reads the web app polls while an order is in progress: logged only on warnings and
  // errors, so the logs show what changed (orders, payments, refunds, webhooks), not every refresh.
  app.get(
    '/orders/:orderId',
    {
      logLevel: 'warn',
      schema: {
        tags: ['orders'],
        summary: 'Order details, statuses and timeline',
        params: OrderIdParams,
        response: { 200: Order, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => getOrder(prisma, req.params.orderId),
  );

  // By customer id rather than ?email= so personal data stays out of URLs and logs.
  app.get(
    '/customers/:customerId/orders',
    {
      logLevel: 'warn',
      schema: {
        tags: ['orders'],
        summary: "A customer's orders, newest first",
        params: CustomerIdParams,
        response: { 200: OrderListResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ orders: await listCustomerOrders(prisma, req.params.customerId) }),
  );
};
