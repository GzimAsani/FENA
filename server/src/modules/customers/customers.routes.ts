import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { CustomerProfile, ErrorResponse, IdentifyRequest } from '@fena/shared';
import { prisma } from '../../db.js';
import { vatRateFor } from '../pricing/pricing.js';
import { getCustomerByEmailOr404 } from './customers.service.js';

export const customerRoutes: FastifyPluginAsyncZod = async (app) => {
  // POST (not GET) so the email is not written into URLs, browser history and access logs.
  app.post(
    '/customers/identify',
    {
      schema: {
        tags: ['customers'],
        summary: 'Identify a customer by email (not authentication, see docs/ASSUMPTIONS.md #1)',
        body: IdentifyRequest,
        response: { 200: CustomerProfile, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const customer = await getCustomerByEmailOr404(prisma, req.body.email);
      return {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        deliveryCountry: customer.deliveryCountry,
        orderCurrency: customer.orderCurrency,
        vatRateBps: vatRateFor(customer.deliveryCountry),
        coupons: customer.discountCoupons
          .map(({ code, discountPercentage, category, expired, status }) => ({
            code,
            discountPercentage,
            category,
            expired,
            status,
          }))
          .sort((a, b) => a.code.localeCompare(b.code)),
      };
    },
  );
};
