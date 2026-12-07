// Domain errors carry a stable machine-readable `code` (for API clients and the UI)
// and an HTTP status, so business rules never need to know about Fastify.
export class AppError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** The request is well-formed but breaks a business rule (e.g. expired coupon, product unavailable). */
export const unprocessable = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 422, message, details);

/** The caller could not prove who it is (e.g. a webhook with a missing or wrong signature). */
export const unauthorized = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 401, message, details);

export const notFound = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 404, message, details);

/** The resource is in a state that does not allow the action (e.g. paying an expired order). */
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 409, message, details);
