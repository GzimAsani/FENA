// Seed logic, shared by `prisma db seed` (prisma/seed.ts) and the integration tests (data reset).
// Customers and products come from JSON files in the original data structures of the brief.
// To use the official data instead, replace the files in prisma/seed-data/.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { DbClient } from '../src/db.js';

const category = z.enum(['furniture', 'electronics']).nullable();

const CustomerSeed = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email(),
  deliveryCountry: z.enum(['GB', 'IE']),
  orderCurrency: z.enum(['GBP', 'EUR']),
  completedOrdersCount: z.number().int().nonnegative(),
  abandonedOrdersCount: z.number().int().nonnegative(),
  discountCoupons: z.array(
    z.object({
      code: z.string(),
      expired: z.boolean(),
      discountPercentage: z.number().int().min(1).max(100),
      category,
    }),
  ),
});

const ProductSeed = z.object({
  id: z.string(),
  name: z.string(),
  shortDescription: z.string(),
  inStock: z.number().int(),
  allowSellingWhenOutOfStock: z.boolean(),
  category,
  priceList: z.object({
    gbpMinor: z.number().int().nonnegative().optional(),
    eurMinor: z.number().int().nonnegative().optional(),
  }),
});

function load<T>(file: string, schema: z.ZodType<T>): T[] {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./seed-data/${file}`, import.meta.url), 'utf8'),
  );
  return z.array(schema).parse(raw);
}

/** Inserts or resets all seed customers, coupons and products (safe to run repeatedly). */
export async function seedDatabase(db: DbClient) {
  const customers = load('customers.json', CustomerSeed);
  const products = load('products.json', ProductSeed);

  for (const p of products) {
    const data = {
      name: p.name,
      shortDescription: p.shortDescription,
      inStock: p.inStock,
      allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
      category: p.category,
      priceGbpMinor: p.priceList.gbpMinor ?? null,
      priceEurMinor: p.priceList.eurMinor ?? null,
    };
    await db.product.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
  }

  for (const c of customers) {
    const data = {
      name: c.name,
      email: c.email.trim().toLowerCase(),
      deliveryCountry: c.deliveryCountry,
      orderCurrency: c.orderCurrency,
      completedOrdersCount: c.completedOrdersCount,
      abandonedOrdersCount: c.abandonedOrdersCount,
    };
    await db.customer.upsert({ where: { id: c.id }, create: { id: c.id, ...data }, update: data });

    for (const coupon of c.discountCoupons) {
      const couponData = {
        expired: coupon.expired,
        discountPercentage: coupon.discountPercentage,
        category: coupon.category,
      };
      await db.discountCoupon.upsert({
        where: { customerId_code: { customerId: c.id, code: coupon.code } },
        create: { customerId: c.id, code: coupon.code, ...couponData },
        update: { ...couponData, status: 'available' },
      });
    }
  }

  return { products: products.length, customers: customers.length };
}
