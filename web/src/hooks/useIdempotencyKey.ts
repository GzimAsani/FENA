import { useState } from 'react';

/**
 * One Idempotency-Key per checkout attempt. The key stays the same while the request stays the
 * same, so if "Place order" is retried (a timeout, a lost response, a second click), the server
 * returns the order it already created instead of creating a second one. When the cart or coupon
 * changes, it is a new request and gets a new key.
 */
export function useIdempotencyKey(request: unknown): string {
  const fingerprint = JSON.stringify(request);
  const [state, setState] = useState(() => ({ fingerprint, key: crypto.randomUUID() }));
  if (state.fingerprint !== fingerprint) {
    // Updating state during render is React's pattern for "reset when an input changes".
    const next = { fingerprint, key: crypto.randomUUID() };
    setState(next);
    return next.key;
  }
  return state.key;
}
