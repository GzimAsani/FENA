// Webhook signatures: proof that a webhook really comes from the payment provider and was not
// changed on the way. Same scheme as Stripe: header `t=<unix seconds>,v1=<hex HMAC-SHA256>`, where
// the HMAC covers "<t>.<raw body>" and uses a secret that only we and the provider know.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'payment-signature';

/** A signed webhook older (or newer) than this is rejected, so a captured one cannot be replayed later. */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

const hmac = (secret: string, timestamp: number, rawBody: string) =>
  createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

/** Used by the (mock) provider when it sends a webhook. */
export function signWebhook(secret: string, rawBody: string, now = new Date()): string {
  const timestamp = Math.floor(now.getTime() / 1000);
  return `t=${timestamp},v1=${hmac(secret, timestamp, rawBody)}`;
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'malformed' | 'timestamp_out_of_range' | 'mismatch' };

/** Used by our webhook endpoint. Must be given the body exactly as received, before JSON parsing. */
export function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  header: string | undefined,
  now = new Date(),
): SignatureCheck {
  if (!header) return { ok: false, reason: 'missing' };

  const parts = new Map(
    header.split(',').map((part) => {
      const [key = '', ...rest] = part.trim().split('=');
      return [key, rest.join('=')] as const;
    }),
  );
  const timestamp = Number(parts.get('t'));
  const signature = parts.get('v1') ?? '';
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) {
    return { ok: false, reason: 'malformed' };
  }

  if (Math.abs(now.getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'timestamp_out_of_range' };
  }

  // Constant-time comparison: a normal `===` stops at the first different character, and the
  // timing difference could help an attacker guess a valid signature byte by byte.
  const expected = Buffer.from(hmac(secret, timestamp, rawBody), 'hex');
  const received = Buffer.from(signature, 'hex');
  return timingSafeEqual(expected, received) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
