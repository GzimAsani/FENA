// Checkout logic shared by the quote endpoint and order creation:
// load customer, products and coupon → check business rules → price with the pricing engine.
// It only reads. Order creation will run it inside a transaction and then reserve stock and the
// coupon with atomic conditional updates (the checks here can be outdated a moment later).
import { MAX_QUANTITY_PER_PRODUCT, type CartItem } from '@fena/shared';
import type { z } from 'zod';
import type { DbClient } from '../../db.js';
import { unprocessable } from '../../lib/errors.js';
import { getCustomerForOrder } from '../customers/customers.service.js';
import { assertCouponUsable, priceOrder, unitPriceFor } from '../pricing/pricing.js';

type CartItem = z.infer<typeof CartItem>;

export interface PrepareOrderInput {
  email: string;
  items: CartItem[];
  couponCode?: string | undefined;
}

/** "Mug × 1" + "Mug × 2" → "Mug × 3", keeping the order in which products were first added. */
export function mergeCartItems(items: CartItem[]): CartItem[] {
  const merged = new Map<string, number>();
  for (const { productId, quantity } of items) {
    merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  }
  return [...merged].map(([productId, quantity]) => {
    if (quantity > MAX_QUANTITY_PER_PRODUCT) {
      throw unprocessable(
        'QUANTITY_LIMIT_EXCEEDED',
        `At most ${MAX_QUANTITY_PER_PRODUCT} units of one product per order`,
        { productId, quantity },
      );
    }
    return { productId, quantity };
  });
}

export async function prepareOrder(db: DbClient, input: PrepareOrderInput) {
  const customer = await getCustomerForOrder(db, input.email);
  const currency = customer.orderCurrency;
  const items = mergeCartItems(input.items);

  // Products: they must exist, be sold in the customer's currency and (unless backorders are
  // allowed) have enough stock.
  const products = await db.product.findMany({
    where: { id: { in: items.map((i) => i.productId) } },
  });
  const byId = new Map(products.map((p) => [p.id, p]));

  const missing = items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
  if (missing.length > 0) {
    throw unprocessable('PRODUCT_NOT_FOUND', 'Some products do not exist', { productIds: missing });
  }

  const lines = items.map(({ productId, quantity }) => {
    const product = byId.get(productId)!;
    const unitPriceMinor = unitPriceFor(product, currency);
    if (unitPriceMinor === null) {
      throw unprocessable(
        'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
        `${product.name} is not sold in ${currency}`,
        { productId, currency },
      );
    }

    const available = Math.max(product.inStock, 0);
    if (quantity > available && !product.allowSellingWhenOutOfStock) {
      const message =
        available === 0
          ? `${product.name} is out of stock`
          : `Only ${available} × ${product.name} in stock`;
      throw unprocessable('INSUFFICIENT_STOCK', message, {
        productId,
        requested: quantity,
        available,
      });
    }

    return {
      productId,
      productName: product.name,
      category: product.category,
      unitPriceMinor,
      quantity,
      backorderedQuantity: Math.max(quantity - available, 0),
    };
  });

  // Coupon: looked up among this customer's coupons only, so another customer's code is "not found".
  let coupon = null;
  if (input.couponCode) {
    coupon = customer.discountCoupons.find((c) => c.code.toUpperCase() === input.couponCode);
    if (!coupon) {
      throw unprocessable(
        'COUPON_NOT_FOUND',
        `Coupon ${input.couponCode} is not valid for this customer`,
      );
    }
    assertCouponUsable(coupon, lines);
  }

  const priced = priceOrder({
    currency,
    deliveryCountry: customer.deliveryCountry,
    lines,
    coupon: coupon && {
      code: coupon.code,
      discountPercentage: coupon.discountPercentage,
      category: coupon.category,
    },
  });

  return { customer, coupon, priced, products: byId };
}

export type PreparedOrder = Awaited<ReturnType<typeof prepareOrder>>;
