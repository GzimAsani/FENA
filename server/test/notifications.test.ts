// Order confirmation emails: created with the payment, sent by the worker with retries, never
// affecting the order. The last block sends real email to Mailpit.
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import type { App } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import {
  SEND_ORDER_CONFIRMATION,
  startNotificationsWorker,
} from '../src/jobs/notifications.worker.js';
import { logger } from '../src/lib/logger.js';
import {
  createSmtpMailer,
  type EmailMessage,
  type Mailer,
} from '../src/modules/notifications/mailer.js';
import { sendOrderConfirmation } from '../src/modules/notifications/notifications.service.js';
import { startOutboxRelay } from '../src/outbox/relay.js';
import { closeQueues, createQueues, type Queues } from '../src/queue/queues.js';
import { createRedisConnection } from '../src/queue/redis.js';
import { createTestApp, payOrder, placeOrder, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

/** A fake mailer: records what was sent, or fails while `failuresLeft` > 0. */
function fakeMailer(failures = 0) {
  const sent: EmailMessage[] = [];
  let failuresLeft = failures;
  const mailer: Mailer = {
    async send(message) {
      if (failuresLeft > 0) {
        failuresLeft--;
        throw new Error('SMTP 421 service not available');
      }
      sent.push(message);
    },
  };
  return { mailer, sent };
}

async function paidOrder(): Promise<Order> {
  const res = await placeOrder(app, {
    email: 'alice@example.com',
    items: [{ productId: 'prd_001', quantity: 1 }],
  });
  return payOrder(app, (res.json() as Order).id);
}

const notificationOf = (orderId: string) =>
  prisma.notification.findFirstOrThrow({ where: { orderId } });
const eventTypes = async (orderId: string) =>
  (await prisma.orderEvent.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })).map(
    (e) => e.type,
  );

describe('confirmation email', () => {
  it('is recorded as pending in the same transaction as the payment', async () => {
    const order = await paidOrder();

    expect(order.notifications).toEqual([
      { type: 'order_confirmation', status: 'pending', attempts: 0, sentAt: null },
    ]);
    const outbox = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: order.id, type: 'order.paid' },
    });
    expect(outbox.payload).toEqual({ orderId: order.id });
  });

  it('is sent to the customer and shown on the timeline', async () => {
    const order = await paidOrder();
    const { mailer, sent } = fakeMailer();

    const result = await sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: false });

    expect(result).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'alice@example.com',
      subject: `Order #${order.number} confirmed`,
      messageId: `<order-${order.id}.confirmation@shop.example>`,
    });
    const notification = await notificationOf(order.id);
    expect(notification).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(notification.sentAt).not.toBeNull();
    expect((await eventTypes(order.id)).at(-1)).toBe('email.sent');
  });

  it('is not sent twice when the job runs again', async () => {
    const order = await paidOrder();
    const { mailer, sent } = fakeMailer();

    await sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: false });
    const again = await sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: false });

    expect(again).toBe('already_sent');
    expect(sent).toHaveLength(1);
  });

  it('records a failed attempt and lets the retry send it', async () => {
    const order = await paidOrder();
    const { mailer, sent } = fakeMailer(1);

    await expect(
      sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: false }),
    ).rejects.toThrow('SMTP 421');
    expect(await notificationOf(order.id)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'Error: SMTP 421 service not available',
    });

    await sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: false });

    expect(sent).toHaveLength(1);
    expect(await notificationOf(order.id)).toMatchObject({
      status: 'sent',
      attempts: 2,
      lastError: null,
    });
    const timeline = await prisma.orderEvent.findMany({
      where: { orderId: order.id, type: 'email.sent' },
    });
    expect(timeline[0]?.message).toContain('(attempt 2)');
  });

  it('after the final failed attempt: marked failed for follow-up, and the order stays paid', async () => {
    const order = await paidOrder();
    const { mailer } = fakeMailer(99);

    await expect(
      sendOrderConfirmation(prisma, mailer, order.id, { finalAttempt: true }),
    ).rejects.toThrow();

    expect(await notificationOf(order.id)).toMatchObject({ status: 'failed', attempts: 1 });
    expect((await eventTypes(order.id)).at(-1)).toBe('email.failed');
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
  });
});

describe('notifications worker (BullMQ retries)', () => {
  let redis: ReturnType<typeof createRedisConnection>;
  let workerRedis: ReturnType<typeof createRedisConnection>;
  let queue: Queue;

  beforeAll(() => {
    redis = createRedisConnection('producer');
    workerRedis = createRedisConnection('worker');
    queue = new Queue('notifications', { connection: redis });
  });
  beforeEach(() => queue.obliterate({ force: true }));
  afterAll(async () => {
    await queue.close();
    redis.disconnect();
    workerRedis.disconnect();
  });

  /** Like the relay's job, but with fast retries (production backoff starts at 5 s). */
  const enqueue = (orderId: string) =>
    queue.add(
      SEND_ORDER_CONFIRMATION,
      { orderId },
      { jobId: randomUUID(), attempts: 3, backoff: { type: 'fixed', delay: 50 } },
    );

  it('retries a failing email provider until the email is sent, exactly once', async () => {
    const order = await paidOrder();
    const { mailer, sent } = fakeMailer(2); // fails twice, then works
    const worker = startNotificationsWorker({
      db: prisma,
      connection: workerRedis,
      mailer,
      log: logger,
    });
    try {
      await enqueue(order.id);
      await expect
        .poll(async () => (await notificationOf(order.id)).status, { timeout: 5_000 })
        .toBe('sent');
      expect(sent).toHaveLength(1);
      expect((await notificationOf(order.id)).attempts).toBe(3);
    } finally {
      await worker.close();
    }
  });

  it('gives up after the last attempt and marks the email failed', async () => {
    const order = await paidOrder();
    const { mailer } = fakeMailer(99);
    const worker = startNotificationsWorker({
      db: prisma,
      connection: workerRedis,
      mailer,
      log: logger,
    });
    try {
      await enqueue(order.id);
      await expect
        .poll(async () => (await notificationOf(order.id)).status, { timeout: 5_000 })
        .toBe('failed');
      expect((await notificationOf(order.id)).attempts).toBe(3);
      expect((await eventTypes(order.id)).filter((t) => t === 'email.failed')).toHaveLength(1);
    } finally {
      await worker.close();
    }
  });
});

describe('real email through Mailpit (end to end)', () => {
  const mailpit = `http://${config.SMTP_HOST}:8025/api/v1`;
  let redis: ReturnType<typeof createRedisConnection>;
  let workerRedis: ReturnType<typeof createRedisConnection>;
  let queues: Queues;

  beforeAll(async () => {
    redis = createRedisConnection('producer');
    workerRedis = createRedisConnection('worker');
    queues = createQueues(redis);
    await queues.notifications.obliterate({ force: true });
  });
  afterAll(async () => {
    await closeQueues(queues);
    redis.disconnect();
    workerRedis.disconnect();
  });

  it('payment → outbox → relay → worker → SMTP: the customer receives the email', async () => {
    await fetch(`${mailpit}/messages`, { method: 'DELETE' });
    const order = await paidOrder();
    const relay = startOutboxRelay({ db: prisma, queues, intervalMs: 50, log: logger });
    const worker = startNotificationsWorker({
      db: prisma,
      connection: workerRedis,
      mailer: createSmtpMailer({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        from: config.EMAIL_FROM,
      }),
      log: logger,
    });
    try {
      await expect
        .poll(async () => (await notificationOf(order.id)).status, { timeout: 8_000 })
        .toBe('sent');

      const inbox = (await (await fetch(`${mailpit}/messages`)).json()) as {
        messages: Array<{ Subject: string; To: Array<{ Address: string }> }>;
      };
      const mails = inbox.messages.filter((m) => m.Subject === `Order #${order.number} confirmed`);
      expect(mails).toHaveLength(1);
      expect(mails[0]?.To[0]?.Address).toBe('alice@example.com');
    } finally {
      await worker.close();
      await relay.stop();
    }
  });
});
