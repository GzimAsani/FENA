import { describe, expect, it } from 'vitest';
import type { Product } from '@fena/shared';
import { MAX_QUANTITY_PER_PRODUCT } from '@fena/shared/limits';
import {
  cartReducer,
  emptyCart,
  maxOrderable,
  parseStoredCart,
  toQuoteRequest,
  type Cart,
} from './cart';

const product = (over: Partial<Product>): Product => ({
  id: 'prd_x',
  name: 'Product',
  shortDescription: '',
  category: null,
  currency: 'GBP',
  unitPriceMinor: 1000,
  unitPriceInclVatMinor: 1200,
  inStock: 5,
  backorderAllowed: false,
  availability: 'in_stock',
  ...over,
});

describe('maxOrderable', () => {
  it('is the stock for normal products, up to the per-order limit', () => {
    expect(maxOrderable(product({ inStock: 2 }))).toBe(2);
    expect(maxOrderable(product({ inStock: 0, availability: 'out_of_stock' }))).toBe(0);
    expect(maxOrderable(product({ inStock: MAX_QUANTITY_PER_PRODUCT + 50 }))).toBe(
      MAX_QUANTITY_PER_PRODUCT,
    );
  });

  it('is the per-order limit when the shop sells on backorder', () => {
    expect(maxOrderable(product({ inStock: 2, backorderAllowed: true }))).toBe(
      MAX_QUANTITY_PER_PRODUCT,
    );
    expect(
      maxOrderable(product({ inStock: 0, backorderAllowed: true, availability: 'backorder' })),
    ).toBe(MAX_QUANTITY_PER_PRODUCT);
  });

  it('is 0 when the product has no price in the customer currency', () => {
    expect(
      maxOrderable(
        product({ unitPriceMinor: null, availability: 'not_sold_in_currency', inStock: 100 }),
      ),
    ).toBe(0);
  });
});

describe('cartReducer', () => {
  it('adds a product, then increases its quantity up to the maximum', () => {
    let cart = cartReducer(emptyCart, { type: 'add', productId: 'a', max: 2 });
    cart = cartReducer(cart, { type: 'add', productId: 'a', max: 2 });
    cart = cartReducer(cart, { type: 'add', productId: 'a', max: 2 });
    expect(cart.items).toEqual([{ productId: 'a', quantity: 2 }]);
  });

  it('removes a product when its quantity goes to 0', () => {
    const cart: Cart = { items: [{ productId: 'a', quantity: 1 }], couponCode: null };
    expect(
      cartReducer(cart, { type: 'setQuantity', productId: 'a', quantity: 0, max: 5 }).items,
    ).toEqual([]);
  });

  it('never adds a product that cannot be ordered', () => {
    expect(cartReducer(emptyCart, { type: 'add', productId: 'a', max: 0 }).items).toEqual([]);
  });

  it('keeps the coupon until it is cleared', () => {
    const cart = cartReducer(emptyCart, { type: 'setCoupon', couponCode: 'WELCOME10' });
    expect(cart.couponCode).toBe('WELCOME10');
    expect(cartReducer(cart, { type: 'clear' })).toEqual(emptyCart);
  });
});

describe('toQuoteRequest', () => {
  it('is null for an empty cart, and includes the coupon only when there is one', () => {
    expect(toQuoteRequest('a@b.c', emptyCart)).toBeNull();
    const items = [{ productId: 'a', quantity: 2 }];
    expect(toQuoteRequest('a@b.c', { items, couponCode: null })).toEqual({
      email: 'a@b.c',
      items,
    });
    expect(toQuoteRequest('a@b.c', { items, couponCode: 'X' })?.couponCode).toBe('X');
  });
});

describe('parseStoredCart', () => {
  it('reads a saved cart and drops anything invalid', () => {
    const raw = JSON.stringify({
      items: [{ productId: 'a', quantity: 2 }, { productId: 'b', quantity: -1 }, { quantity: 3 }],
      couponCode: 'X',
    });
    expect(parseStoredCart(raw)).toEqual({
      items: [{ productId: 'a', quantity: 2 }],
      couponCode: 'X',
    });
  });

  it('starts empty when nothing (or garbage) is stored', () => {
    expect(parseStoredCart(null)).toEqual(emptyCart);
    expect(parseStoredCart('{not json')).toEqual(emptyCart);
  });
});
