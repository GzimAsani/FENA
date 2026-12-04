// Seeds customers and products from JSON files that follow the original data structures in the brief.
// To use the official data instead, replace the files in prisma/seed-data/ and run `npm run db:seed`.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { prisma } from '../src/db.js';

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
  const raw: unknown = JSON.parse(readFileSync(new URL(`./seed-data/${file}`, import.meta.url), 'utf8'));
  return z.array(schema).parse(raw);
}

async function main() {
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
    await prisma.product.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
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
    await prisma.customer.upsert({ where: { id: c.id }, create: { id: c.id, ...data }, update: data });

    for (const coupon of c.discountCoupons) {
      const couponData = {
        expired: coupon.expired,
        discountPercentage: coupon.discountPercentage,
        category: coupon.category,
      };
      await prisma.discountCoupon.upsert({
        where: { customerId_code: { customerId: c.id, code: coupon.code } },
        create: { customerId: c.id, code: coupon.code, ...couponData },
        update: couponData,
      });
    }
  }

  console.log(`Seeded ${products.length} products and ${customers.length} customers.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
