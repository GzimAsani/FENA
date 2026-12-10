import { describe, expect, it } from 'vitest';
import type { Order, PaymentAttempt } from '@fena/shared';
import {
  formatCountdown,
  listPollInterval,
  paymentView,
  pollInterval,
  secondsLeft,
} from './order-state';

const now = new Date('2026-12-08T10:05:00Z');

const attempt = (status: PaymentAttempt['status']): PaymentAttempt => ({
  id: '00000000-0000-4000-8000-000000000001',
  status,
  simulatedOutcome: 'success',
  amountMinor: 1000,
  currency: 'GBP',
  failureReason: status === 'failed' ? 'Card declined' : null,
  createdAt: '2026-12-08T10:01:00Z',
  completedAt: null,
});

const order = (over: Partial<Order> = {}): Order => ({
  id: '00000000-0000-4000-8000-000000000000',
  number: 1,
  status: 'awaiting_payment',
  paymentStatus: 'pending',
  customer: { id: 'cus_001', name: 'Alice', email: 'alice@example.com' },
  currency: 'GBP',
  deliveryCountry: 'GB',
  vatRateBps: 2000,
  coupon: null,
  lines: [],
  subtotalMinor: 1000,
  discountMinor: 0,
  vatMinor: 200,
  totalMinor: 1200,
  expiresAt: '2026-12-08T10:10:00Z', // 5 minutes after `now`
  paidAt: null,
  expiredAt: null,
  cancelledAt: null,
  refundRequestedAt: null,
  refundedAt: null,
  createdAt: '2026-12-08T10:00:00Z',
  paymentAttempts: [],
  refund: null,
  notifications: [],
  events: [],
  ...over,
});

describe('paymentView', () => {
  it('can pay before the deadline, also after a declined attempt', () => {
    expect(paymentView(order(), now)).toBe('awaiting_payment');
    expect(paymentView(order({ paymentAttempts: [attempt('failed')] }), now)).toBe(
      'awaiting_payment',
    );
  });

  it('waits for the provider while an attempt is processing, even past the deadline', () => {
    const processing = order({ paymentAttempts: [attempt('processing')] });
    expect(paymentView(processing, now)).toBe('processing');
    expect(paymentView(processing, new Date('2026-12-08T10:11:00Z'))).toBe('processing');
  });

  it('closes the window at the deadline, before the expiry job has run', () => {
    expect(paymentView(order(), new Date('2026-12-08T10:10:00Z'))).toBe('window_closed');
  });

  it('follows the server once the payment has a final status', () => {
    expect(paymentView(order({ paymentStatus: 'paid' }), now)).toBe('paid');
    expect(paymentView(order({ paymentStatus: 'expired' }), now)).toBe('expired');
    expect(paymentView(order({ paymentStatus: 'refunded' }), now)).toBe('refunded');
    expect(paymentView(order({ paymentStatus: 'cancelled' }), now)).toBe('cancelled');
  });
});

describe('countdown', () => {
  it('counts the seconds left and formats them as m:ss', () => {
    expect(secondsLeft(order(), now)).toBe(300);
    expect(secondsLeft(order(), new Date('2026-12-08T10:20:00Z'))).toBe(0);
    expect(formatCountdown(425)).toBe('7:05');
  });
});

const at = (time: string) => new Date(`2026-12-08T${time}Z`);

describe('pollInterval', () => {
  it('asks every second while the provider or the email worker is busy', () => {
    expect(pollInterval(order({ paymentAttempts: [attempt('processing')] }), now)).toBe(1000);
    expect(
      pollInterval(
        order({
          paymentStatus: 'paid',
          notifications: [
            { type: 'order_confirmation', status: 'pending', attempts: 0, sentAt: null },
          ],
        }),
        now,
      ),
    ).toBe(1000);
  });

  it('sleeps until the deadline while unpaid, but never more than a minute', () => {
    // Deadline 10:10:00. Five minutes left: wait the one-minute maximum.
    expect(pollInterval(order(), now)).toBe(60_000);
    // 20 seconds left: wake exactly at the deadline.
    expect(pollInterval(order(), at('10:09:40'))).toBe(20_000);
    // Never a burst of requests just before the deadline.
    expect(pollInterval(order(), at('10:09:59.990'))).toBe(1000);
  });

  it('checks every 5 seconds after the deadline, until the expiry job has run', () => {
    expect(pollInterval(order(), at('10:10:00'))).toBe(5000);
    expect(pollInterval(order(), at('10:10:12'))).toBe(5000);
  });

  it('asks about 10 times while an order waits the full 10 minutes, not 120', () => {
    let time = new Date('2026-12-08T10:00:00Z').getTime();
    let requests = 0;
    while (time < new Date('2026-12-08T10:10:00Z').getTime()) {
      time += pollInterval(order(), new Date(time)) as number;
      requests += 1;
    }
    expect(requests).toBe(10);
  });

  it('stops when nothing can change', () => {
    expect(pollInterval(order({ paymentStatus: 'expired' }), now)).toBe(false);
    expect(pollInterval(order({ paymentStatus: 'refunded' }), now)).toBe(false);
    expect(pollInterval(order({ paymentStatus: 'cancelled' }), now)).toBe(false);
    expect(pollInterval(order({ paymentStatus: 'paid' }), now)).toBe(false);
  });

  it('stops for an expired order even if a payment attempt never got an answer', () => {
    expect(
      pollInterval(
        order({ paymentStatus: 'expired', paymentAttempts: [attempt('processing')] }),
        now,
      ),
    ).toBe(false);
  });
});

describe('listPollInterval', () => {
  const summary = (paymentStatus: Order['paymentStatus'], expiresAt = '2026-12-08T10:10:00Z') => ({
    paymentStatus,
    expiresAt,
  });

  it('wakes for the earliest unpaid deadline', () => {
    const orders = [
      summary('paid'),
      summary('pending', '2026-12-08T10:10:00Z'),
      summary('pending', '2026-12-08T10:05:30Z'),
    ];
    expect(listPollInterval(orders, now)).toBe(30_000);
  });

  it('checks every 5 seconds while a refund is settling', () => {
    expect(listPollInterval([summary('pending'), summary('refund_pending')], now)).toBe(5000);
  });

  it('stops when no order can change', () => {
    expect(listPollInterval([summary('paid'), summary('expired')], now)).toBe(false);
    expect(listPollInterval([], now)).toBe(false);
  });
});
