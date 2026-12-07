// Order creation: reservations, idempotency and races between concurrent customers.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { createTestApp, errorCode, placeOrder, postJson, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(resetData); // every test starts with full shelves and unused coupons
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

type OrderBody = {
  id: string;
  number: number;
  status: string;
  paymentStatus: string;
  totalMinor: number;
  expiresAt: string;
  createdAt: string;
  lines: Array<{ productId: string; quantity: number; backorderedQuantity: number }>;
  events: Array<{ type: string }>;
};

const alice = 'alice@example.com';
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const couponStatus = async (code: string) =>
  (await prisma.discountCoupon.findFirstOrThrow({ where: { code } })).status;

describe('POST /orders', () => {
  it('creates an order priced exactly like the quote, awaiting payment', async () => {
    const cart = {
      email: alice,
      items: [{ productId: 'prd_001', quantity: 1 }],
      couponCode: 'FURNITURE20',
    };
    const quote = (await postJson(app, '/orders/quote', cart)).json() as { totalMinor: number };

    const res = await placeOrder(app, cart);
    expect(res.statusCode).toBe(201);
    const order = res.json() as OrderBody;
    expect(order).toMatchObject({
      status: 'awaiting_payment',
      paymentStatus: 'pending',
      totalMinor: quote.totalMinor, // 47904: the price the customer saw is the price stored
      events: [{ type: 'order.created' }],
    });

    // Unpaid orders expire 10 minutes (ORDER_PAYMENT_TTL_SECONDS) after creation.
    const ttlMs = Date.parse(order.expiresAt) - Date.parse(order.createdAt);
    expect(ttlMs).toBe(600_000);
  });

  it('reserves stock and the coupon', async () => {
    await placeOrder(app, {
      email: alice,
      items: [{ productId: 'prd_001', quantity: 2 }],
      couponCode: 'WELCOME10',
    });
    expect(await stockOf('prd_001')).toBe(3); // seed: 5
    expect(await couponStatus('WELCOME10')).toBe('reserved');

    // The reserved coupon can no longer be used, not even quoted
    const again = await postJson(app, '/orders/quote', {
      email: alice,
      items: [{ productId: 'prd_008', quantity: 1 }],
      couponCode: 'WELCOME10',
    });
    expect(errorCode(again)).toBe('COUPON_UNAVAILABLE');
  });

  it('lets backorder products go below zero and records the backordered units', async () => {
    // Standing desk: 2 in stock, backorders allowed
    const res = await placeOrder(app, {
      email: alice,
      items: [{ productId: 'prd_010', quantity: 3 }],
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as OrderBody).lines[0]).toMatchObject({
      quantity: 3,
      backorderedQuantity: 1,
    });
    expect(await stockOf('prd_010')).toBe(-1);
  });

  it('changes nothing when the order is rejected', async () => {
    // Two lines: the table is fine, the bookshelf asks for more than exists → whole order fails
    const res = await placeOrder(app, {
      email: alice,
      items: [
        { productId: 'prd_001', quantity: 1 },
        { productId: 'prd_003', quantity: 5 },
      ],
      couponCode: 'WELCOME10',
    });
    expect(res.statusCode).toBe(422);
    expect(await stockOf('prd_001')).toBe(5);
    expect(await couponStatus('WELCOME10')).toBe('available');
    expect(await prisma.order.count()).toBe(0);
  });

  it('cannot be created for an email that belongs to no customer (422)', async () => {
    const res = await placeOrder(app, {
      email: 'nobody@example.com',
      items: [{ productId: 'prd_001', quantity: 1 }],
    });

    expect(res.statusCode).toBe(422);
    expect(errorCode(res)).toBe('CUSTOMER_NOT_FOUND');
    expect(await stockOf('prd_001')).toBe(5); // nothing reserved
    expect(await prisma.order.count()).toBe(0);
  });

  it('requires an Idempotency-Key header', async () => {
    const res = await postJson(app, '/orders', {
      email: alice,
      items: [{ productId: 'prd_001', quantity: 1 }],
    });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_ERROR');
  });
});

describe('POST /orders: idempotency (double clicks and retries)', () => {
  const cart = { email: alice, items: [{ productId: 'prd_001', quantity: 1 }] };

  it('returns the same order for a retried request instead of creating a second one', async () => {
    const key = randomUUID();
    const first = await placeOrder(app, cart, key);
    const retry = await placeOrder(app, cart, key);

    expect(retry.statusCode).toBe(201);
    expect((retry.json() as OrderBody).id).toBe((first.json() as OrderBody).id);
    expect(first.headers['idempotent-replayed']).toBe('false');
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await prisma.order.count()).toBe(1);
    expect(await stockOf('prd_001')).toBe(4); // decremented once, not twice
  });

  it('treats the same body with keys in a different order as the same request', async () => {
    const key = randomUUID();
    await placeOrder(app, { email: alice, items: cart.items }, key);
    const retry = await placeOrder(app, { items: cart.items, email: alice }, key);
    expect(retry.statusCode).toBe(201);
    expect(await prisma.order.count()).toBe(1);
  });

  it('rejects the same key with a different body', async () => {
    const key = randomUUID();
    await placeOrder(app, cart, key);
    const res = await placeOrder(
      app,
      { email: alice, items: [{ productId: 'prd_001', quantity: 2 }] },
      key,
    );
    expect(res.statusCode).toBe(422);
    expect(errorCode(res)).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('does not remember failures, so the customer can fix the cart and retry with the same key', async () => {
    const key = randomUUID();
    const failed = await placeOrder(
      app,
      { email: alice, items: [{ productId: 'prd_005', quantity: 1 }] },
      key,
    ); // sold out
    expect(failed.statusCode).toBe(422);
    expect(await prisma.idempotencyKey.count()).toBe(0);
  });

  it('creates one order when the same request arrives twice at the same moment', async () => {
    const key = randomUUID();
    const [a, b] = await Promise.all([placeOrder(app, cart, key), placeOrder(app, cart, key)]);

    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect((a.json() as OrderBody).id).toBe((b.json() as OrderBody).id);
    expect(await prisma.order.count()).toBe(1);
    expect(await stockOf('prd_001')).toBe(4);
  });
});

describe('POST /orders: races between customers', () => {
  it('sells the last item exactly once when five customers order it at the same moment', async () => {
    // Walnut bookshelf: 1 in stock, no backorders
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        placeOrder(app, { email: alice, items: [{ productId: 'prd_003', quantity: 1 }] }),
      ),
    );

    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 422, 422, 422, 422]);
    expect(results.filter((r) => r.statusCode === 422).map(errorCode)).toEqual(
      Array(4).fill('INSUFFICIENT_STOCK'),
    );
    expect(await stockOf('prd_003')).toBe(0); // never negative
    expect(await prisma.order.count()).toBe(1);
  });

  it('lets one coupon back only one order when two orders use it at the same moment', async () => {
    const order = () =>
      placeOrder(app, {
        email: alice,
        items: [{ productId: 'prd_008', quantity: 1 }],
        couponCode: 'WELCOME10',
      });
    const results = await Promise.all([order(), order()]);

    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect(errorCode(results.find((r) => r.statusCode === 422)!)).toBe('COUPON_UNAVAILABLE');
    expect(await couponStatus('WELCOME10')).toBe('reserved');
    expect(await stockOf('prd_008')).toBe(49); // the losing order's stock reservation rolled back
  });
});

describe('reading orders', () => {
  it('keeps the prices it was created with when the catalogue price changes', async () => {
    const cart = {
      email: alice,
      items: [{ productId: 'prd_001', quantity: 2 }], // oak table
      couponCode: 'WELCOME10',
    };
    const created = await placeOrder(app, cart);
    expect(created.statusCode).toBe(201);
    const order = created.json() as { id: string; totalMinor: number };

    // The shop raises the price of the table after the order was placed.
    await prisma.product.update({ where: { id: 'prd_001' }, data: { priceGbpMinor: 99_900 } });
    const newQuote = (await postJson(app, '/orders/quote', cart)).json() as { totalMinor: number };
    expect(newQuote.totalMinor).not.toBe(order.totalMinor); // the change took effect...

    // ...but the existing order, and what the customer is asked to pay, stay as they were.
    const reloaded = await app.inject({ method: 'GET', url: `/orders/${order.id}` });
    expect(reloaded.json()).toEqual(created.json());
    const payment = await postJson(
      app,
      `/orders/${order.id}/payments`,
      { simulate: 'success' },
      { 'idempotency-key': randomUUID() },
    );
    const attempt = (payment.json() as { paymentAttempts: Array<{ amountMinor: number }> })
      .paymentAttempts[0];
    expect(attempt?.amountMinor).toBe(order.totalMinor);
  });

  it('returns order details by id', async () => {
    const created = (
      await placeOrder(app, { email: alice, items: [{ productId: 'prd_004', quantity: 2 }] })
    ).json() as OrderBody;

    const res = await app.inject({ method: 'GET', url: `/orders/${created.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: created.id,
      customer: { id: 'cus_001', email: alice },
      lines: [{ productId: 'prd_004', quantity: 2 }],
    });
  });

  it("lists a customer's orders, newest first", async () => {
    await placeOrder(app, { email: alice, items: [{ productId: 'prd_004', quantity: 1 }] });
    await placeOrder(app, { email: alice, items: [{ productId: 'prd_008', quantity: 3 }] });

    const res = await app.inject({ method: 'GET', url: '/customers/cus_001/orders' });
    expect(res.statusCode).toBe(200);
    const { orders } = res.json() as { orders: Array<{ number: number; itemCount: number }> };
    expect(orders.map((o) => o.itemCount)).toEqual([3, 1]);
    expect(orders[0]!.number).toBeGreaterThan(orders[1]!.number);
  });

  it('returns 404 for an unknown order or customer, and 400 for a malformed order id', async () => {
    const unknown = await app.inject({ method: 'GET', url: `/orders/${randomUUID()}` });
    expect(unknown.statusCode).toBe(404);
    expect(errorCode(unknown)).toBe('ORDER_NOT_FOUND');

    const noCustomer = await app.inject({ method: 'GET', url: '/customers/cus_999/orders' });
    expect(errorCode(noCustomer)).toBe('CUSTOMER_NOT_FOUND');

    expect((await app.inject({ method: 'GET', url: '/orders/not-a-uuid' })).statusCode).toBe(400);
  });
});
