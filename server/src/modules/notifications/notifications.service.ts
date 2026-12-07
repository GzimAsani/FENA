// Sending the order confirmation and recording the outcome on the order.
import type { prisma as PrismaClientInstance } from '../../db.js';
import { getOrder } from '../orders/orders.service.js';
import type { Mailer } from './mailer.js';
import { renderOrderConfirmation } from './order-confirmation.js';

type Db = typeof PrismaClientInstance;

export const ORDER_CONFIRMATION = 'order_confirmation';

export type SendResult = 'sent' | 'already_sent';

/**
 * One attempt to send an order's confirmation email. Throws when sending fails, so the job is
 * retried with backoff. On the final attempt the notification is marked `failed` and the failure is
 * shown on the timeline. Email never changes the order or payment status.
 *
 * Delivery is "at least once": if the process dies after the mail server accepted the email but
 * before we record it, the retry sends it again with the same Message-ID. No email system can make
 * an SMTP send and a database write one atomic step.
 */
export async function sendOrderConfirmation(
  db: Db,
  mailer: Mailer,
  orderId: string,
  opts: { finalAttempt: boolean; messageDomain?: string },
): Promise<SendResult> {
  const order = await getOrder(db, orderId);
  // The email address as it was when the order was placed (snapshot on the order).
  const { customerEmail } = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { customerEmail: true },
  });

  // Normally created with the payment (webhook-handler.ts); created here if it is missing.
  const notification = await db.notification.upsert({
    where: { orderId_type: { orderId, type: ORDER_CONFIRMATION } },
    create: { orderId, type: ORDER_CONFIRMATION, recipient: customerEmail },
    update: {},
  });
  if (notification.status === 'sent') return 'already_sent'; // a repeated job: do not email twice

  const attempt = notification.attempts + 1;
  await db.notification.update({ where: { id: notification.id }, data: { attempts: attempt } });

  try {
    await mailer.send({
      to: notification.recipient,
      messageId: `<order-${order.id}.confirmation@${opts.messageDomain ?? 'shop.example'}>`,
      ...renderOrderConfirmation(order),
    });
  } catch (err) {
    const lastError = String(err).slice(0, 1000);
    if (!opts.finalAttempt) {
      await db.notification.update({ where: { id: notification.id }, data: { lastError } });
    } else {
      await db.$transaction([
        db.notification.update({
          where: { id: notification.id },
          data: { lastError, status: 'failed' },
        }),
        db.orderEvent.create({
          data: {
            orderId,
            type: 'email.failed',
            message: `The confirmation email could not be sent after ${attempt} attempts. It needs a manual follow-up.`,
          },
        }),
      ]);
    }
    throw err;
  }

  const sentAt = new Date();
  await db.$transaction([
    db.notification.update({
      where: { id: notification.id },
      data: { status: 'sent', sentAt, lastError: null },
    }),
    db.orderEvent.create({
      data: {
        orderId,
        type: 'email.sent',
        message: `Confirmation email sent to ${notification.recipient}${attempt > 1 ? ` (attempt ${attempt})` : ''}.`,
        createdAt: sentAt,
      },
    }),
  ]);
  return 'sent';
}
