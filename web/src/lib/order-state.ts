// What the order page should show, and how often to ask the server for news. Pure functions of the
// order and the current time, so every state is easy to test (order-state.test.ts).
import type { Order, PaymentAttempt } from '@fena/shared';

export type PaymentView =
  | 'awaiting_payment' // can pay now
  | 'processing' // the provider is working on a payment
  | 'window_closed' // deadline passed; the expiry job will cancel the order within seconds
  | 'paid'
  | 'refund_pending'
  | 'refunded'
  | 'expired'
  | 'cancelled';

export const lastAttempt = (order: Order): PaymentAttempt | undefined =>
  order.paymentAttempts.at(-1);

export function paymentView(order: Order, now: Date): PaymentView {
  switch (order.paymentStatus) {
    case 'paid':
    case 'refund_pending':
    case 'refunded':
    case 'expired':
    case 'cancelled':
      return order.paymentStatus;
    case 'pending':
      // A payment started in time may still succeed after the deadline (docs/ASSUMPTIONS.md #20).
      if (lastAttempt(order)?.status === 'processing') return 'processing';
      return now >= new Date(order.expiresAt) ? 'window_closed' : 'awaiting_payment';
  }
}

/** Seconds left to pay, never negative. */
export const secondsLeft = (order: Order, now: Date) =>
  Math.max(0, Math.ceil((new Date(order.expiresAt).getTime() - now.getTime()) / 1000));

/** 7:05 */
export const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * How often to refresh the order, in ms (false = not at all). Results arrive asynchronously
 * (provider webhooks, the email worker, the expiry job), so the page asks again while something is
 * still on its way: every second while waiting on the provider or the email, every 5 seconds while
 * the order waits for payment (to notice expiry), and never once nothing can change any more.
 */
export function pollInterval(order: Order): number | false {
  // An attempt only matters while the order can still be paid: once it has expired, a stuck
  // attempt (the provider never answered) must not keep the page polling forever.
  const paymentOnItsWay =
    order.paymentStatus === 'pending' && lastAttempt(order)?.status === 'processing';
  const waitingOnProvider = paymentOnItsWay || order.refund?.status === 'pending';
  const emailOnItsWay = order.notifications.some((n) => n.status === 'pending');
  if (waitingOnProvider || emailOnItsWay) return 1000;
  if (order.paymentStatus === 'pending') return 5000;
  return false;
}
