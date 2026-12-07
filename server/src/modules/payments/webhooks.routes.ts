// Incoming webhooks from the payment provider.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponse } from '@fena/shared';
import { config } from '../../config.js';
import { prisma } from '../../db.js';
import { unauthorized } from '../../lib/errors.js';
import { ProviderEvent, WebhookAck } from './provider-events.js';
import { SIGNATURE_HEADER, verifyWebhookSignature } from './signature.js';
import { processProviderEvent } from './webhook-handler.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The body exactly as received; set for webhook routes only (signatures cover these bytes). */
    rawBody?: string;
  }
}

/**
 * Fastify plugins are encapsulated: the JSON parser replaced here applies only to the routes
 * registered inside this plugin, not to the rest of the API.
 */
export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  // The signature is computed over the exact bytes the provider sent. Re-serialising the parsed
  // JSON could change spacing or key order and break it, so we keep the original string as well.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(null, undefined); // invalid JSON: the signature check or validation will reject it
    }
  });

  app.post(
    '/webhooks/payment-provider',
    {
      schema: {
        tags: ['webhooks'],
        summary: 'Payment provider webhook (HMAC-signed)',
        description:
          `Header \`${SIGNATURE_HEADER}: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">\`. ` +
          'Answers 401 for a missing, wrong or older-than-5-minutes signature. Each event id is ' +
          'processed once; a repeated delivery is acknowledged with `duplicate: true`. Any non-2xx ' +
          'answer makes the provider retry later.',
        body: ProviderEvent,
        response: { 200: WebhookAck, 400: ErrorResponse, 401: ErrorResponse, 422: ErrorResponse },
      },
      // Runs before body validation: an unsigned request learns nothing about our schema.
      preValidation: async (req) => {
        const check = verifyWebhookSignature(
          config.PAYMENT_WEBHOOK_SECRET,
          req.rawBody ?? '',
          req.headers[SIGNATURE_HEADER] as string | undefined,
        );
        if (!check.ok) {
          req.log.warn({ reason: check.reason }, 'rejected webhook: bad signature');
          throw unauthorized('INVALID_SIGNATURE', 'Webhook signature is missing or invalid');
        }
      },
    },
    async (req) => {
      const event = req.body;
      const { duplicate } = await processProviderEvent(prisma, event);
      req.log.info(
        { eventId: event.id, type: event.type, duplicate },
        'provider webhook processed',
      );
      return { received: true as const, duplicate };
    },
  );
};
