// Each customer has their own cart, saved in the browser. Customers pay in different currencies,
// so a cart is never carried over from one customer to another.
import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  type Dispatch,
  type ReactNode,
} from 'react';
import { cartReducer, parseStoredCart, type Cart, type CartAction } from './cart';

const CartContext = createContext<{ cart: Cart; dispatch: Dispatch<CartAction> } | null>(null);

/** Mount with `key={email}` so switching customer loads that customer's cart. */
export function CartProvider({ email, children }: { email: string; children: ReactNode }) {
  const storageKey = `fena.cart.${email}`;
  const [cart, dispatch] = useReducer(cartReducer, storageKey, (key) =>
    parseStoredCart(localStorage.getItem(key)),
  );

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(cart));
  }, [storageKey, cart]);

  return <CartContext.Provider value={{ cart, dispatch }}>{children}</CartContext.Provider>;
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart must be used inside <CartProvider>');
  return context;
}
