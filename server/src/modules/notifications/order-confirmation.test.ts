import { describe, expect, it } from 'vitest';
import type { Order, PricedLine } from '@fena/shared';
import { withSimulatedFailures, type EmailMessage, type Mailer } from './mailer.js';
import { renderOrderConfirmation } from './order-confirmation.js';

const line = (over: Partial<PricedLine>): PricedLine => ({
  productId: 'prd_x',
  productName: 'Product',
  category: null,
  unitPriceMinor: 1000,
  quantity: 1,
  backorderedQuantity: 0,
  netMinor: 1000,
  discountMinor: 0,
  vatMinor: 0,
  totalMinor: 1000,
  ...over,
});

// An Irish customer paying in EUR with a category coupon: 15% off electronics only.
const order: Order = {
  id: '0d6f3f0e-6c1b-4a51-9d4b-6f7f3f9e2a11',
  number: 1042,
  status: 'confirmed',
  paymentStatus: 'paid',
  customer: { id: 'cus_002', name: 'Seán Murphy', email: 'sean.murphy@example.ie' },
  currency: 'EUR',
  deliveryCountry: 'IE',
  vatRateBps: 2300,
  coupon: { code: 'TECH15', discountPercentage: 15, category: 'electronics' },
  lines: [
    line({
      productName: '27" 4K Monitor <Pro>',
      category: 'electronics',
      unitPriceMinor: 30000,
      netMinor: 30000,
      discountMinor: 4500,
      vatMinor: 5865,
      totalMinor: 31365,
    }),
    line({
      productName: 'Office Chair',
      category: 'furniture',
      unitPriceMinor: 15000,
      quantity: 2,
      backorderedQuantity: 1,
      netMinor: 30000,
      vatMinor: 6900,
      totalMinor: 36900,
    }),
  ],
  subtotalMinor: 60000,
  discountMinor: 4500,
  vatMinor: 12765,
  totalMinor: 68265,
  expiresAt: '2026-12-07T10:10:00.000Z',
  paidAt: '2026-12-07T10:01:00.000Z',
  expiredAt: null,
  cancelledAt: null,
  refundRequestedAt: null,
  refundedAt: null,
  createdAt: '2026-12-07T10:00:00.000Z',
  paymentAttempts: [],
  refund: null,
  notifications: [],
  events: [],
};

describe('order confirmation email', () => {
  const email = renderOrderConfirmation(order);

  it('has the order number in the subject and greets the customer by first name', () => {
    expect(email.subject).toBe('Order #1042 confirmed');
    expect(email.text).toMatch(/^Hi Seán,/);
  });

  it('shows the amounts from the order snapshot, in the order currency', () => {
    expect(email.text).toContain('Subtotal: €600.00');
    expect(email.text).toContain('Discount (TECH15, 15% on electronics): −€45.00');
    expect(email.text).toContain('VAT (23%, IE): €127.65');
    expect(email.text).toContain('Total paid: €682.65');
    expect(email.text).toContain('- Office Chair: 2 × €150.00 = €300.00');
  });

  it('says which units ship later (backorder)', () => {
    expect(email.text).toContain('1 of these will ship later (backorder)');
    expect(email.html).toContain('1 of these will ship later (backorder)');
  });

  it('escapes product names in the HTML version', () => {
    expect(email.html).toContain('27&quot; 4K Monitor &lt;Pro&gt;');
    expect(email.html).not.toContain('<Pro>');
  });

  it('has no discount line without a coupon', () => {
    const plain = renderOrderConfirmation({ ...order, coupon: null, discountMinor: 0 });
    expect(plain.text).not.toContain('Discount');
  });
});

describe('simulated email failures (demo setting)', () => {
  const sent: EmailMessage[] = [];
  const mailer: Mailer = { send: async (m) => void sent.push(m) };
  const message = { to: 'a@b.c', messageId: '<x@y>', subject: 's', text: 't', html: 'h' };

  it('fails when the random draw is below the rate, and sends otherwise', async () => {
    const draws = [0.1, 0.9];
    const flaky = withSimulatedFailures(mailer, 0.3, () => draws.shift()!);

    await expect(flaky.send(message)).rejects.toThrow('Simulated email provider failure');
    await flaky.send(message);

    expect(sent).toHaveLength(1);
  });

  it('is switched off with a rate of 0', () => {
    expect(withSimulatedFailures(mailer, 0)).toBe(mailer);
  });
});
