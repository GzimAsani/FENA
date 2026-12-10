// The cart is plain data plus pure functions, so its rules are easy to test (cart.test.ts).
// It holds only product ids and quantities: prices always come from the server's quote.
import type { Product, QuoteRequest } from '@fena/shared';
import { MAX_QUANTITY_PER_PRODUCT } from '@fena/shared/limits';

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface Cart {
  items: CartItem[];
  couponCode: string | null;
}

export const emptyCart: Cart = { items: [], couponCode: null };

export type CartAction =
  | { type: 'add'; productId: string; max: number }
  | { type: 'setQuantity'; productId: string; quantity: number; max: number }
  | { type: 'remove'; productId: string }
  | { type: 'setCoupon'; couponCode: string | null }
  | { type: 'clear' };

/**
 * How many units of a product one order can take: everything in stock, or up to the per-order
 * limit when the shop sells it on backorder. 0 when it cannot be ordered at all.
 */
export function maxOrderable(product: Product): number {
  if (product.availability === 'not_sold_in_currency') return 0;
  if (product.backorderAllowed) return MAX_QUANTITY_PER_PRODUCT;
  return Math.min(product.inStock, MAX_QUANTITY_PER_PRODUCT);
}

export function cartReducer(cart: Cart, action: CartAction): Cart {
  switch (action.type) {
    case 'add': {
      const current = cart.items.find((i) => i.productId === action.productId)?.quantity ?? 0;
      return setQuantity(cart, action.productId, current + 1, action.max);
    }
    case 'setQuantity':
      return setQuantity(cart, action.productId, action.quantity, action.max);
    case 'remove':
      return { ...cart, items: cart.items.filter((i) => i.productId !== action.productId) };
    case 'setCoupon':
      return { ...cart, couponCode: action.couponCode };
    case 'clear':
      return emptyCart;
  }
}

/** Quantities stay between 1 and `max`; 0 or less removes the item. */
function setQuantity(cart: Cart, productId: string, quantity: number, max: number): Cart {
  const clamped = Math.min(Math.floor(quantity), max);
  if (clamped <= 0) return cartReducer(cart, { type: 'remove', productId });
  const exists = cart.items.some((i) => i.productId === productId);
  const items = exists
    ? cart.items.map((i) => (i.productId === productId ? { ...i, quantity: clamped } : i))
    : [...cart.items, { productId, quantity: clamped }];
  return { ...cart, items };
}

/** What to send to /orders/quote and /orders; null for an empty cart (nothing to price). */
export function toQuoteRequest(email: string, cart: Cart): QuoteRequest | null {
  if (cart.items.length === 0) return null;
  return {
    email,
    items: cart.items.map(({ productId, quantity }) => ({ productId, quantity })),
    ...(cart.couponCode && { couponCode: cart.couponCode }),
  };
}

/** Reads a cart saved by an earlier visit; anything unreadable becomes an empty cart. */
export function parseStoredCart(raw: string | null): Cart {
  if (!raw) return emptyCart;
  try {
    const value = JSON.parse(raw) as Partial<Cart>;
    const items = Array.isArray(value.items)
      ? value.items.filter(
          (i): i is CartItem =>
            typeof i?.productId === 'string' && Number.isInteger(i.quantity) && i.quantity > 0,
        )
      : [];
    return { items, couponCode: typeof value.couponCode === 'string' ? value.couponCode : null };
  } catch {
    return emptyCart;
  }
}
