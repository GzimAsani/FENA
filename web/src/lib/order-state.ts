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

const SECOND = 1000;
/** The longest an unpaid order goes unchecked: covers a payment or cancel made on another device,
 * and a wrong clock on this one (the deadline is compared with it). */
const MAX_QUIET_WAIT = 60 * SECOND;
/** After the deadline, until the expiry job (every 15 s) has marked the order expired. */
const AFTER_DEADLINE = 5 * SECOND;

/**
 * How long to wait before checking an unpaid order again. Nothing about it changes on its own
 * before the deadline, which the page already knows, so it sleeps until then (a minute at most)
 * instead of asking every few seconds: about 10 requests over the 10 minutes instead of 120.
 */
export function untilExpiryCheck(expiresAt: string, now: Date): number {
  const untilDeadline = new Date(expiresAt).getTime() - now.getTime();
  if (untilDeadline <= 0) return AFTER_DEADLINE;
  return Math.min(Math.max(untilDeadline, SECOND), MAX_QUIET_WAIT);
}

/**
 * How long to wait before refreshing the order, in ms (false = not at all). Results arrive
 * asynchronously (provider webhooks, the email worker, the expiry job), so the page asks again
 * while something is on its way: every second while waiting on the provider or the email, at the
 * deadline while the order waits for payment, and never once nothing can change any more.
 * TanStack Query recomputes this after every fetch, and refetches when the tab regains focus.
 */
export function pollInterval(order: Order, now: Date): number | false {
  // An attempt only matters while the order can still be paid: once it has expired, a stuck
  // attempt (the provider never answered) must not keep the page polling forever.
  const paymentOnItsWay =
    order.paymentStatus === 'pending' && lastAttempt(order)?.status === 'processing';
  const waitingOnProvider = paymentOnItsWay || order.refund?.status === 'pending';
  const emailOnItsWay = order.notifications.some((n) => n.status === 'pending');
  if (waitingOnProvider || emailOnItsWay) return SECOND;
  if (order.paymentStatus === 'pending') return untilExpiryCheck(order.expiresAt, now);
  return false;
}

/**
 * The order list: a refund settles within seconds, so check every 5 seconds while one is pending;
 * otherwise wake for the earliest unpaid order's deadline, like the order page.
 */
export function listPollInterval(
  orders: Pick<Order, 'paymentStatus' | 'expiresAt'>[],
  now: Date,
): number | false {
  if (orders.some((o) => o.paymentStatus === 'refund_pending')) return 5 * SECOND;
  const waits = orders
    .filter((o) => o.paymentStatus === 'pending')
    .map((o) => untilExpiryCheck(o.expiresAt, now));
  return waits.length > 0 ? Math.min(...waits) : false;
}
