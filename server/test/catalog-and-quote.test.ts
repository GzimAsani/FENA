// Integration tests: real HTTP requests (via app.inject) through validation, services and Postgres.
// Data comes from prisma/seed-data; the comments name the seed edge case each test relies on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_PRODUCTS_PER_ORDER, MAX_QUANTITY_PER_PRODUCT, type Product } from '@fena/shared';
import { buildApp, type App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { createTestApp, errorCode, postJson, resetData } from './helpers.js';

let app: App;
beforeAll(async () => {
  await resetData(); // independent of which test file ran before
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const quote = (body: unknown) => postJson(app, '/orders/quote', body);

describe('POST /customers/identify', () => {
  it('finds a customer regardless of email case and surrounding spaces', async () => {
    const res = await postJson(app, '/customers/identify', { email: '  Conor.Byrne@Example.IE ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: 'cus_003',
      deliveryCountry: 'IE',
      orderCurrency: 'GBP', // seed: IE customer who pays in GBP
      vatRateBps: 2300,
      coupons: [{ code: 'TECH25', category: 'electronics', expired: false, status: 'available' }],
    });
  });

  it('returns 404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
    const res = await postJson(app, '/customers/identify', { email: 'nobody@example.com' });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res)).toBe('CUSTOMER_NOT_FOUND');
  });

  it('returns 400 VALIDATION_ERROR for an invalid email', async () => {
    const res = await postJson(app, '/customers/identify', { email: 'not-an-email' });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_ERROR');
  });
});

describe('GET /products', () => {
  it('prices the catalogue in the requested currency and reports availability', async () => {
    const res = await app.inject({ method: 'GET', url: '/products?currency=EUR' });
    expect(res.statusCode).toBe(200);
    const byId = Object.fromEntries(
      (res.json() as { products: Product[] }).products.map((p) => [p.id, p]),
    );

    expect(byId['prd_001']).toMatchObject({
      unitPriceMinor: 57900,
      backorderAllowed: false,
      availability: 'in_stock',
    });
    expect(byId['prd_002']).toMatchObject({
      inStock: 0,
      backorderAllowed: true,
      availability: 'backorder',
    });
    expect(byId['prd_005']).toMatchObject({ inStock: 0, availability: 'out_of_stock' });
    expect(byId['prd_006']).toMatchObject({
      unitPriceMinor: null, // GBP-only product
      availability: 'not_sold_in_currency',
    });
    // Without a delivery country there is no VAT-inclusive price.
    expect(byId['prd_001']?.unitPriceInclVatMinor).toBeNull();
  });

  it('adds the VAT of the delivery country when it is given', async () => {
    const prices = async (query: string) => {
      const res = await app.inject({ method: 'GET', url: `/products?${query}` });
      expect(res.statusCode).toBe(200);
      const products = (res.json() as { products: Product[] }).products;
      return Object.fromEntries(products.map((p) => [p.id, p.unitPriceInclVatMinor]));
    };

    const gb = await prices('currency=GBP&deliveryCountry=GB');
    const ieInGbp = await prices('currency=GBP&deliveryCountry=IE');
    expect(gb['prd_008']).toBe(1559); // Ceramic Mug £12.99 + 20%
    expect(ieInGbp['prd_008']).toBe(1598); // same GBP price + 23% Irish VAT
    expect(gb['prd_007']).toBeNull(); // not sold in GBP
    expect(
      (await app.inject({ method: 'GET', url: '/products?currency=GBP&deliveryCountry=FR' }))
        .statusCode,
    ).toBe(400);
  });

  it('rejects a missing or unsupported currency', async () => {
    expect((await app.inject({ method: 'GET', url: '/products' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/products?currency=USD' })).statusCode).toBe(
      400,
    );
  });
});

describe('POST /orders/quote: pricing', () => {
  it('uses the customer currency for prices and the delivery country for VAT', async () => {
    // Conor: delivers to IE (23% VAT) but pays in GBP
    const res = await quote({
      email: 'conor.byrne@example.ie',
      items: [{ productId: 'prd_008', quantity: 1 }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      currency: 'GBP',
      deliveryCountry: 'IE',
      vatRateBps: 2300,
      subtotalMinor: 1299, // GBP price of the mug
      vatMinor: 299, // 1299 × 23% = 298.77 → 299
      totalMinor: 1598,
    });
  });

  it('merges repeated products into one line before pricing', async () => {
    const res = await quote({
      email: 'alice@example.com',
      items: [
        { productId: 'prd_009', quantity: 1 },
        { productId: 'prd_009', quantity: 2 },
      ],
    });
    const body = res.json() as { lines: Array<{ quantity: number }>; vatMinor: number };
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]?.quantity).toBe(3);
    // VAT per unit: 3 × round(66.6) = 3 × 67. The same as three separate lines would give.
    expect(body.vatMinor).toBe(201);
  });

  it('applies a coupon case-insensitively, before VAT', async () => {
    const res = await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_001', quantity: 1 }],
      couponCode: 'furniture20',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      coupon: { code: 'FURNITURE20', discountPercentage: 20, category: 'furniture' },
      subtotalMinor: 49900,
      discountMinor: 9980,
      vatMinor: 7984, // 20% of 39920, not of 49900
      totalMinor: 47904,
    });
  });

  it('reports units that will be backordered', async () => {
    // Standing desk: 2 in stock, backorders allowed
    const res = await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_010', quantity: 3 }],
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { lines: unknown[] }).lines[0]).toMatchObject({
      quantity: 3,
      backorderedQuantity: 1,
    });
  });

  it('has no side effects: stock and coupons are untouched', async () => {
    const before = await prisma.product.findUniqueOrThrow({ where: { id: 'prd_003' } });
    await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_003', quantity: 1 }],
      couponCode: 'WELCOME10',
    });
    const after = await prisma.product.findUniqueOrThrow({ where: { id: 'prd_003' } });
    const coupon = await prisma.discountCoupon.findFirstOrThrow({ where: { code: 'WELCOME10' } });
    expect(after.inStock).toBe(before.inStock);
    expect(coupon.status).toBe('available');
  });
});

describe('POST /orders/quote: business rule violations', () => {
  const halfLimitPlusOne = Math.floor(MAX_QUANTITY_PER_PRODUCT / 2) + 1;
  const cases: Array<[string, unknown, string]> = [
    [
      'unknown customer',
      { email: 'nobody@example.com', items: [{ productId: 'prd_001', quantity: 1 }] },
      'CUSTOMER_NOT_FOUND',
    ],
    [
      'unknown product',
      { email: 'alice@example.com', items: [{ productId: 'prd_999', quantity: 1 }] },
      'PRODUCT_NOT_FOUND',
    ],
    [
      'product not sold in the customer currency (GBP-only hub, EUR customer)',
      { email: 'sean.murphy@example.ie', items: [{ productId: 'prd_006', quantity: 1 }] },
      'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
    ],
    [
      'more than in stock, backorders not allowed (bookshelf: 1 left)',
      { email: 'alice@example.com', items: [{ productId: 'prd_003', quantity: 2 }] },
      'INSUFFICIENT_STOCK',
    ],
    [
      'sold out, backorders not allowed (monitor)',
      { email: 'alice@example.com', items: [{ productId: 'prd_005', quantity: 1 }] },
      'INSUFFICIENT_STOCK',
    ],
    [
      'merged quantity above the limit',
      {
        email: 'alice@example.com',
        // Each line is within the limit; merged ("Mug × 2 lines") they are over it.
        items: [
          { productId: 'prd_008', quantity: halfLimitPlusOne },
          { productId: 'prd_008', quantity: halfLimitPlusOne },
        ],
      },
      'QUANTITY_LIMIT_EXCEEDED',
    ],
    [
      "another customer's coupon",
      {
        email: 'conor.byrne@example.ie',
        items: [{ productId: 'prd_001', quantity: 1 }],
        couponCode: 'FURNITURE20', // belongs to Alice
      },
      'COUPON_NOT_FOUND',
    ],
    [
      'expired coupon',
      {
        email: 'alice@example.com',
        items: [{ productId: 'prd_001', quantity: 1 }],
        couponCode: 'SUMMER15',
      },
      'COUPON_EXPIRED',
    ],
    [
      'category coupon with no matching product',
      {
        email: 'alice@example.com',
        items: [{ productId: 'prd_004', quantity: 1 }],
        couponCode: 'FURNITURE20',
      },
      'COUPON_NOT_APPLICABLE',
    ],
  ];

  it.each(cases)('rejects %s with 422', async (_name, body, code) => {
    const res = await quote(body);
    expect(res.statusCode).toBe(422);
    expect(errorCode(res)).toBe(code);
  });

  it('says how many are left, or that the product is out of stock', async () => {
    const someLeft = await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_003', quantity: 2 }], // bookshelf: 1 left
    });
    const noneLeft = await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_005', quantity: 1 }], // monitor: sold out
    });
    expect(someLeft.json().error.message).toBe('Only 1 × Walnut Bookshelf in stock');
    expect(noneLeft.json().error.message).toBe('27" 4K Monitor is out of stock');
  });

  // The limits come from @fena/shared/limits, so these tests follow when a limit changes.
  it('accepts the maximum quantity of one product and rejects one more with 400', async () => {
    const desk = (quantity: number) =>
      quote({ email: 'alice@example.com', items: [{ productId: 'prd_010', quantity }] }); // backorder allowed
    expect((await desk(MAX_QUANTITY_PER_PRODUCT)).statusCode).toBe(200);
    const res = await desk(MAX_QUANTITY_PER_PRODUCT + 1);
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_ERROR');
  });

  it('accepts the maximum number of products in one request and rejects one more with 400', async () => {
    const items = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ productId: `prd_x${i}`, quantity: 1 }));
    // At the limit the request is valid, so it reaches the product lookup (these ids don't exist).
    const atLimit = await quote({
      email: 'alice@example.com',
      items: items(MAX_PRODUCTS_PER_ORDER),
    });
    expect(errorCode(atLimit)).toBe('PRODUCT_NOT_FOUND');
    const overLimit = await quote({
      email: 'alice@example.com',
      items: items(MAX_PRODUCTS_PER_ORDER + 1),
    });
    expect(overLimit.statusCode).toBe(400);
    expect(errorCode(overLimit)).toBe('VALIDATION_ERROR');
  });

  it('rejects an empty cart and a fractional quantity with 400', async () => {
    expect((await quote({ email: 'alice@example.com', items: [] })).statusCode).toBe(400);
    const res = await quote({
      email: 'alice@example.com',
      items: [{ productId: 'prd_001', quantity: 1.5 }],
    });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_ERROR');
  });
});

describe('API conventions', () => {
  it('mounts the queue dashboard only when enabled (it has no login)', async () => {
    expect((await app.inject({ method: 'GET', url: '/admin/queues' })).statusCode).toBe(200);

    const production = await buildApp({ queueDashboard: false });
    try {
      expect((await production.inject({ method: 'GET', url: '/admin/queues' })).statusCode).toBe(
        404,
      );
    } finally {
      await production.close();
    }
  });

  it('answers unknown routes with the standard error shape', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res)).toBe('ROUTE_NOT_FOUND');
  });

  it('answers malformed JSON with 400 in the standard error shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/orders/quote',
      headers: { 'content-type': 'application/json' },
      payload: '{"email":',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty('error.code');
  });

  it('serves the OpenAPI document', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(Object.keys((res.json() as { paths: object }).paths)).toEqual(
      expect.arrayContaining(['/customers/identify', '/products', '/orders/quote']),
    );
  });
});
