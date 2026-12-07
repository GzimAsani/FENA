// One place that talks HTTP to the API. Every failure becomes an ApiError with the server's
// stable error code and human-readable message (see ErrorResponse in @fena/shared).
import type { ErrorResponse } from '@fena/shared';

/** In development Vite forwards /api/* to the Fastify API (vite.config.ts), so calls are same-origin. */
const BASE_URL = import.meta.env['VITE_API_URL'] ?? '/api';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** 4xx: the request itself was refused. Retrying the same request will not help. */
  get isClientError() {
    return this.status >= 400 && this.status < 500;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Sent as the Idempotency-Key header: a retry with the same key is answered from the first result. */
  idempotencyKey?: string;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Cannot reach the shop. Check your connection and try again.',
    );
  }

  if (res.ok) return (await res.json()) as T;

  const body = (await res.json().catch(() => null)) as ErrorResponse | null;
  throw new ApiError(
    res.status,
    body?.error.code ?? `HTTP_${res.status}`,
    body?.error.message ?? 'Something went wrong. Please try again.',
    body?.error.details,
  );
}
