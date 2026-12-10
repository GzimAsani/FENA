// Transactional outbox → BullMQ relay, against real Postgres and Redis (test database 1).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/db.js';
import { addOutboxEvent, type OutboxEventType } from '../src/outbox/outbox.js';
import { MAX_RELAY_ATTEMPTS, relayOutboxBatch } from '../src/outbox/relay.js';
import { closeQueues, createQueues, type Queues } from '../src/queue/queues.js';
import { createRedisConnection } from '../src/queue/redis.js';
import { resetData } from './helpers.js';

let redis: ReturnType<typeof createRedisConnection>;
let queues: Queues;

beforeAll(() => {
  redis = createRedisConnection('producer');
  queues = createQueues(redis);
});
beforeEach(async () => {
  await resetData();
  await Promise.all(Object.values(queues).map((q) => q.obliterate({ force: true })));
});
afterAll(async () => {
  await closeQueues(queues);
  redis.disconnect();
  await prisma.$disconnect();
});

const addEvent = (type: OutboxEventType, orderId = 'order-1') =>
  prisma.$transaction((tx) =>
    addOutboxEvent(tx, { type, aggregateId: orderId, payload: { orderId } }),
  );
const waiting = async (queue: keyof Queues) =>
  (await queues[queue].getJobCounts('waiting')).waiting;

describe('outbox relay', () => {
  it('moves pending events into the right queue (job id = event id) and marks them published', async () => {
    const event = await addEvent('order.paid');

    const result = await relayOutboxBatch(prisma, queues);

    expect(result).toEqual({ published: 1, failed: 0, full: false });
    const job = await queues.notifications.getJob(event.id);
    expect(job?.name).toBe('send-order-confirmation');
    expect(job?.data).toEqual({ orderId: 'order-1' });
    const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.publishedAt).not.toBeNull();
  });

  it('does not create a second job when an event is relayed again (crash before marking it)', async () => {
    const event = await addEvent('order.paid');
    await relayOutboxBatch(prisma, queues);
    // Simulate a crash between "job added to Redis" and "row marked as published"
    await prisma.outboxEvent.update({ where: { id: event.id }, data: { publishedAt: null } });

    await relayOutboxBatch(prisma, queues);

    expect(await waiting('notifications')).toBe(1);
  });

  it('only relays events once: a second run finds nothing to do', async () => {
    await addEvent('order.paid');
    await relayOutboxBatch(prisma, queues);
    expect(await relayOutboxBatch(prisma, queues)).toEqual({
      published: 0,
      failed: 0,
      full: false,
    });
  });

  it('keeps an event it cannot route and records the error', async () => {
    const row = await prisma.outboxEvent.create({
      data: { type: 'unknown.event', aggregateId: 'x', payload: {} },
    });

    expect(await relayOutboxBatch(prisma, queues)).toMatchObject({ published: 0, failed: 1 });

    const after = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ publishedAt: null, attempts: 1 });
    expect(after.lastError).toContain('No queue route');
  });

  it('loses nothing when Redis is unavailable: records the failure and publishes on a later run', async () => {
    const event = await addEvent('order.paid');
    const deadRedis = createRedisConnection('producer', 'redis://127.0.0.1:6399'); // nothing listens
    deadRedis.on('error', () => {}); // expected connection errors
    const deadQueues = createQueues(deadRedis);

    expect(await relayOutboxBatch(prisma, deadQueues, 50, 50)).toMatchObject({
      published: 0,
      failed: 1,
    });
    await closeQueues(deadQueues);
    deadRedis.disconnect();

    // Redis is back
    expect(await relayOutboxBatch(prisma, queues)).toMatchObject({ published: 1, failed: 0 });
    expect(await queues.notifications.getJob(event.id)).toBeDefined();
  });

  it('keeps trying through a Redis outage of any length: an outage is not counted against the event', async () => {
    const event = await addEvent('order.paid');
    const deadRedis = createRedisConnection('producer', 'redis://127.0.0.1:6399'); // nothing listens
    deadRedis.on('error', () => {});
    const deadQueues = createQueues(deadRedis);

    // More rounds than the attempt limit; a short timeout keeps the test fast.
    for (let round = 0; round < MAX_RELAY_ATTEMPTS + 5; round++) {
      await relayOutboxBatch(prisma, deadQueues, 50, 50);
    }
    await closeQueues(deadQueues);
    deadRedis.disconnect();

    const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.attempts).toBe(0);
    expect(row.lastError).toContain('Redis');
    // Redis is back: the event goes out, it was not set aside
    expect(await relayOutboxBatch(prisma, queues)).toMatchObject({ published: 1, failed: 0 });
  });

  it('sets an event aside after repeated failures while Redis works, and still relays the others', async () => {
    const stuck = await addEvent('order.paid', 'order-stuck');
    const fine = await addEvent('order.paid', 'order-fine');
    const realAdd = queues.notifications.add.bind(queues.notifications);
    vi.spyOn(queues.notifications, 'add').mockImplementation((name, data, opts) =>
      opts?.jobId === stuck.id
        ? Promise.reject(new Error('Job rejected'))
        : realAdd(name, data, opts),
    );

    expect(await relayOutboxBatch(prisma, queues)).toMatchObject({ published: 1, failed: 1 });
    expect(await queues.notifications.getJob(fine.id)).toBeDefined();
    for (let round = 1; round < MAX_RELAY_ATTEMPTS; round++) await relayOutboxBatch(prisma, queues);
    vi.restoreAllMocks();

    const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: stuck.id } });
    expect(row).toMatchObject({ attempts: MAX_RELAY_ATTEMPTS, publishedAt: null });
    expect(row.lastError).toContain('Job rejected');
    // Left for a human: later runs no longer pick it up
    expect(await relayOutboxBatch(prisma, queues)).toMatchObject({ published: 0, failed: 0 });
  });

  it('lets two relays run at the same time without publishing an event twice', async () => {
    for (let i = 0; i < 20; i++) await addEvent('order.paid', `order-${i}`);

    const [a, b] = await Promise.all([
      relayOutboxBatch(prisma, queues, 10),
      relayOutboxBatch(prisma, queues, 10),
    ]);

    expect(a.published + b.published).toBe(20); // SKIP LOCKED: each took different rows
    expect(await waiting('notifications')).toBe(20);
  });

  it('saves the outbox event only if the business transaction commits', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await addOutboxEvent(tx, { type: 'order.paid', aggregateId: 'o', payload: {} });
        throw new Error('business change failed');
      }),
    ).rejects.toThrow('business change failed');

    expect(await prisma.outboxEvent.count()).toBe(0);
  });
});
