import type { Currency, Product, ProductAvailability } from '@fena/shared';
import type { DbClient } from '../../db.js';
import type { Product as ProductRow } from '../../generated/prisma/client.js';
import { unitPriceFor } from '../pricing/pricing.js';

/** What the shop window shows for a product, for a customer paying in `currency`. */
export function availabilityOf(product: ProductRow, currency: Currency): ProductAvailability {
  if (unitPriceFor(product, currency) === null) return 'not_sold_in_currency';
  if (product.inStock > 0) return 'in_stock';
  return product.allowSellingWhenOutOfStock ? 'backorder' : 'out_of_stock';
}

export function toProductDto(product: ProductRow, currency: Currency): Product {
  return {
    id: product.id,
    name: product.name,
    shortDescription: product.shortDescription,
    category: product.category,
    currency,
    unitPriceMinor: unitPriceFor(product, currency),
    inStock: Math.max(product.inStock, 0), // negative stock = backorders, an internal detail
    backorderAllowed: product.allowSellingWhenOutOfStock,
    availability: availabilityOf(product, currency),
  };
}

export async function listProducts(db: DbClient, currency: Currency): Promise<Product[]> {
  const products = await db.product.findMany({ orderBy: { name: 'asc' } });
  return products.map((p) => toProductDto(p, currency));
}
