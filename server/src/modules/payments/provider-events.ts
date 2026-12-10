// What the payment provider tells us in its webhooks, and what we ask it to do (job payloads).
// This is the provider's contract, not our public API, so it lives here and not in @fena/shared.
import { Currency, SimulatedOutcome } from '@fena/shared';
import { z } from 'zod';

const Money = { amountMinor: z.number().int().positive(), currency: Currency };

const ChargeData = z.object({ paymentAttemptId: z.uuid(), orderId: z.uuid(), ...Money });

export const ProviderEvent = z.discriminatedUnion('type', [
  z.object({
    id: z.string().min(1),
    type: z.literal('charge.succeeded'),
    createdAt: z.iso.datetime(),
    data: ChargeData,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal('charge.failed'),
    createdAt: z.iso.datetime(),
    data: ChargeData.extend({ failureReason: z.string() }),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal('refund.succeeded'),
    createdAt: z.iso.datetime(),
    data: z.object({ refundId: z.uuid(), orderId: z.uuid(), ...Money }),
  }),
]);
export type ProviderEvent = z.infer<typeof ProviderEvent>;

export const WebhookAck = z.object({
  received: z.literal(true),
  duplicate: z.boolean().describe('true when this event id had already been processed'),
});

/** Payload of the "provider-charge" job (outbox event "payment.requested"). */
export interface ChargeRequest {
  paymentAttemptId: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
  simulate: SimulatedOutcome;
}

/** Payload of the "provider-refund" job (outbox event "refund.requested"). */
export interface RefundRequest {
  refundId: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
}
