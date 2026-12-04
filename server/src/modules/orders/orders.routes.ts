import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponse, QuoteRequest, QuoteResponse } from '@fena/shared';
import { prisma } from '../../db.js';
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
};
