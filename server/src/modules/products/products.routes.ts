import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponse, ProductsQuery, ProductsResponse } from '@fena/shared';
import { prisma } from '../../db.js';
import { listProducts } from './products.service.js';

export const productRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/products',
    {
      schema: {
        tags: ['products'],
        summary:
          'Product catalogue priced in the given currency (excl. VAT, and incl. the VAT of ' +
          'deliveryCountry when given)',
        querystring: ProductsQuery,
        response: { 200: ProductsResponse, 400: ErrorResponse },
      },
    },
    async (req) => ({
      products: await listProducts(prisma, req.query.currency, req.query.deliveryCountry),
    }),
  );
};
