import { describe, expect, it } from 'vitest';
import type { Order, PaymentAttempt } from '@fena/shared';
import { formatCountdown, paymentView, pollInterval, secondsLeft } from './order-state';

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

describe('pollInterval', () => {
  it('asks every second while the provider or the email worker is busy', () => {
    expect(pollInterval(order({ paymentAttempts: [attempt('processing')] }))).toBe(1000);
    expect(
      pollInterval(
        order({
          paymentStatus: 'paid',
          notifications: [
            { type: 'order_confirmation', status: 'pending', attempts: 0, sentAt: null },
          ],
        }),
      ),
    ).toBe(1000);
  });

  it('checks every 5 seconds while unpaid, and stops when nothing can change', () => {
    expect(pollInterval(order())).toBe(5000);
    expect(pollInterval(order({ paymentStatus: 'expired' }))).toBe(false);
    expect(pollInterval(order({ paymentStatus: 'refunded' }))).toBe(false);
    expect(pollInterval(order({ paymentStatus: 'cancelled' }))).toBe(false);
  });

  it('stops for an expired order even if a payment attempt never got an answer', () => {
    expect(
      pollInterval(order({ paymentStatus: 'expired', paymentAttempts: [attempt('processing')] })),
    ).toBe(false);
  });
});
