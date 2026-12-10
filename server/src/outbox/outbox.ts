// Transactional outbox: business code records "something must happen in the background" as a row in
// the SAME database transaction as the business change. Either both are saved or neither is.
// The relay (outbox/relay.ts) later copies each row into a BullMQ queue.
import type { Prisma } from '../generated/prisma/client.js';
import type { QueueName } from '../queue/queues.js';

/** Which queue and job name each outbox event type becomes. */
export const OUTBOX_ROUTES = {
  'payment.requested': { queue: 'payments', jobName: 'provider-charge' }, // see jobs/payments.worker.ts
  'order.paid': { queue: 'notifications', jobName: 'send-order-confirmation' }, // jobs/notifications.worker.ts
  'refund.requested': { queue: 'payments', jobName: 'provider-refund' }, // customer or late-payment refund
} as const satisfies Record<string, { queue: QueueName; jobName: string }>;

export type OutboxEventType = keyof typeof OUTBOX_ROUTES;

export interface OutboxEventInput {
  type: OutboxEventType;
  aggregateId: string; // the order (or other entity) the event is about
  payload: Prisma.InputJsonObject;
}

/** Must be called with the transaction client of the business change it belongs to. */
export function addOutboxEvent(tx: Prisma.TransactionClient, event: OutboxEventInput) {
  return tx.outboxEvent.create({ data: event });
}
