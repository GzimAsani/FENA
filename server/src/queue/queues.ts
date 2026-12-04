// Queue names, job payloads and default retry policy.
import { Queue, type DefaultJobOptions } from 'bullmq';
import type { Redis } from 'ioredis';

export const QUEUE_NAMES = ['notifications', 'payments', 'maintenance'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/**
 * Retry with exponential backoff: 5 s, 10 s, 20 s, … (8 attempts ≈ 10 minutes in total).
 * Completed jobs are kept for a day (dashboard and duplicate protection: a job id that still
 * exists is not added again); failed jobs for a week, as a dead-letter list to investigate.
 */
export const defaultJobOptions: DefaultJobOptions = {
  attempts: 8,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 5_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export type Queues = Record<QueueName, Queue>;

export function createQueues(connection: Redis): Queues {
  const make = (name: QueueName) => new Queue(name, { connection, defaultJobOptions });
  return {
    notifications: make('notifications'),
    payments: make('payments'),
    maintenance: make('maintenance'),
  };
}

export async function closeQueues(queues: Queues) {
  await Promise.all(Object.values(queues).map((q) => q.close()));
}
