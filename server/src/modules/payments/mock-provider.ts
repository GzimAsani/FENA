// A stand-in for a real payment provider (Stripe, Adyen, ...), run by the worker.
// A real provider would charge the card on its own servers and call our webhook when done; this one
// waits a moment, decides the result from `simulate`, and calls our webhook the same way: signed,
// and retried until we answer 2xx.
import { UnrecoverableError } from 'bullmq';
import type { ChargeRequest, ProviderEvent, RefundRequest } from './provider-events.js';
import { SIGNATURE_HEADER, signWebhook } from './signature.js';

export const SIMULATED_DECLINE_REASON = 'Card declined (simulated)';

/**
 * Event ids are derived from what they are about, not random: when a delivery is retried, the
 * provider sends the *same* event id again, so our webhook can recognise the repeat.
 */
export function chargeResultEvent(req: ChargeRequest, now = new Date()): ProviderEvent {
  const data = {
    paymentAttemptId: req.paymentAttemptId,
    orderId: req.orderId,
    amountMinor: req.amountMinor,
    currency: req.currency,
  };
  return req.simulate === 'success'
    ? {
        id: `evt_charge_${req.paymentAttemptId}`,
        type: 'charge.succeeded',
        createdAt: now.toISOString(),
        data,
      }
    : {
        id: `evt_charge_${req.paymentAttemptId}`,
        type: 'charge.failed',
        createdAt: now.toISOString(),
        data: { ...data, failureReason: SIMULATED_DECLINE_REASON },
      };
}

export function refundResultEvent(req: RefundRequest, now = new Date()): ProviderEvent {
  return {
    id: `evt_refund_${req.refundId}`,
    type: 'refund.succeeded',
    createdAt: now.toISOString(),
    data: { ...req },
  };
}

export interface WebhookTarget {
  url: string;
  secret: string;
  timeoutMs?: number;
}

/**
 * Sends a signed webhook. Throws if it was not accepted, so the BullMQ job is retried with backoff.
 * A 4xx answer (other than 408/429) means "this event is wrong", and retrying will not change
 * that: the job fails at once and stays in the failed list for investigation.
 */
export async function deliverWebhook(event: ProviderEvent, target: WebhookTarget): Promise<void> {
  const body = JSON.stringify(event);
  const res = await fetch(target.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signWebhook(target.secret, body),
    },
    body,
    signal: AbortSignal.timeout(target.timeoutMs ?? 5_000),
  });
  if (res.ok) return;

  const text = (await res.text()).slice(0, 500);
  const message = `Webhook ${event.id} answered ${res.status}: ${text}`;
  const permanent = res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status);
  throw permanent ? new UnrecoverableError(message) : new Error(message);
}

/**
 * Asking the provider for a result we never received (reconciliation). A real provider answers
 * from its own records (e.g. GET /payments/:id), or says it is still working on it (null). The mock
 * answers from what the customer chose when paying, which is stored on the attempt.
 */
export interface ProviderStatusLookup {
  chargeResult(attempt: ChargeRequest): Promise<ProviderEvent | null>;
  refundResult(refund: RefundRequest): Promise<ProviderEvent | null>;
}

export const mockProviderStatus: ProviderStatusLookup = {
  chargeResult: async (attempt) => chargeResultEvent(attempt),
  refundResult: async (refund) => refundResultEvent(refund),
};
