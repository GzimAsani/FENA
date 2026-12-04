// One place that turns every error into the same JSON shape: { error: { code, message, details? } }.
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { AppError } from './errors.js';

export function errorHandler(err: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  // 1. The request did not match the route's zod schema (missing field, wrong type, ...).
  if (hasZodFastifySchemaValidationErrors(err)) {
    return reply.code(400).send({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'The request is invalid',
        details: {
          issues: err.validation.map((issue) => ({
            path: issue.instancePath || '/',
            message: issue.message,
          })),
        },
      },
    });
  }

  // 2. A business rule was broken (expired coupon, unknown customer, ...): expected, not a bug.
  if (err instanceof AppError) {
    return reply.code(err.statusCode).send({
      error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) },
    });
  }

  // 3. Other client errors raised by Fastify itself, e.g. malformed JSON body.
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return reply.code(err.statusCode).send({
      error: { code: err.code ?? 'BAD_REQUEST', message: err.message },
    });
  }

  // 4. Anything else is a bug: log everything, but never leak internals to the client.
  req.log.error({ err }, 'unhandled error');
  return reply.code(500).send({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
}
