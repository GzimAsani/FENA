// Idempotency-Key handling: a retried request (double click, network retry) returns the original
// response instead of performing the action twice. Used by every POST that creates something
// money-related (orders now; payments and refunds later).
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { prisma as PrismaClientInstance } from '../db.js';
import { unprocessable } from './errors.js';

type Tx = Prisma.TransactionClient;

export interface IdempotentResult<T> {
  statusCode: number;
  body: T;
  /** true when the stored response of an earlier identical request was returned */
  replayed: boolean;
}

/** SHA-256 of the body with object keys sorted, so {a,b} and {b,a} hash the same. */
export function hashRequest(body: unknown): string {
  const canonical = JSON.stringify(body, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

/** Prisma error P2002: an insert hit a unique constraint (the row already exists). */
export const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/**
 * Runs `work` in a transaction exactly once per (scope, key).
 *  1. Key already stored → same body: replay the stored response; different body: 422.
 *  2. Otherwise insert the key FIRST inside the transaction, run the work, store the response.
 *     A concurrent duplicate blocks on the key's primary key until we commit, then fails with a
 *     unique violation and replays our response.
 * Failed work (a thrown error) rolls everything back, key included, so the client may retry.
 */
export async function withIdempotency<T>(params: {
  db: typeof PrismaClientInstance;
  scope: string;
  key: string;
  requestBody: unknown;
  work: (tx: Tx) => Promise<{ statusCode: number; body: T }>;
}): Promise<IdempotentResult<T>> {
  const { db, scope, key, work } = params;
  const requestHash = hashRequest(params.requestBody);

  const findStored = async (): Promise<IdempotentResult<T> | null> => {
    const stored = await db.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw unprocessable(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    }
    return { statusCode: stored.responseStatus!, body: stored.responseBody as T, replayed: true };
  };

  const stored = await findStored();
  if (stored) return stored;

  try {
    return await db.$transaction(
      async (tx) => {
        await tx.idempotencyKey.create({ data: { scope, key, requestHash } });
        const result = await work(tx);
        await tx.idempotencyKey.update({
          where: { scope_key: { scope, key } },
          data: {
            responseStatus: result.statusCode,
            responseBody: result.body as Prisma.InputJsonValue,
          },
        });
        return { ...result, replayed: false };
      },
      { maxWait: 5_000, timeout: 10_000 },
    );
  } catch (err) {
    // A concurrent request with the same key committed first: return its response.
    if (isUniqueViolation(err)) {
      const winner = await findStored();
      if (winner) return winner;
    }
    throw err;
  }
}
