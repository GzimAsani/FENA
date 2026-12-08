// The polled reads stay out of the request log; everything that changes an order stays in it.
import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Order } from '@fena/shared';
import { buildApp, type App } from '../src/app.js';
import { prisma } from '../src/db.js';
import { placeOrder, resetData } from './helpers.js';

const lines: string[] = [];
let app: App;
beforeAll(async () => {
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  app = await buildApp({ logger: { level: 'info', stream } });
  await app.ready();
});
beforeEach(resetData);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const loggedUrls = () =>
  lines.map((line) => (JSON.parse(line) as { req?: { url: string } }).req?.url).filter(Boolean);

it('logs placing an order, but not the reads the order page polls', async () => {
  const placed = await placeOrder(app, {
    email: 'alice@example.com',
    items: [{ productId: 'prd_008', quantity: 1 }],
  });
  expect(placed.statusCode).toBe(201);
  const order = placed.json() as Order;

  const read = await app.inject({ method: 'GET', url: `/orders/${order.id}` });
  const list = await app.inject({ method: 'GET', url: `/customers/${order.customer.id}/orders` });
  expect([read.statusCode, list.statusCode]).toEqual([200, 200]);

  expect(loggedUrls()).toEqual(['/orders']);
});
