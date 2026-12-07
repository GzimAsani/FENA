// Who is shopping. The email identifies the customer; there is no login (docs/ASSUMPTIONS.md #1).
// Only the email is remembered in the browser: the profile (currency, VAT, coupons) is always
// loaded fresh from the server.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CustomerProfile } from '@fena/shared';
import { keys } from '../api/queries';

const STORAGE_KEY = 'fena.customerEmail';

interface Session {
  email: string | null;
  /** After a successful identify: remember the customer and cache their profile. */
  signIn: (profile: CustomerProfile) => void;
  signOut: () => void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState(() => localStorage.getItem(STORAGE_KEY));

  const signIn = useCallback(
    (profile: CustomerProfile) => {
      queryClient.setQueryData(keys.customer(profile.email), profile);
      localStorage.setItem(STORAGE_KEY, profile.email);
      setEmail(profile.email);
    },
    [queryClient],
  );

  const signOut = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setEmail(null);
  }, []);

  const value = useMemo(() => ({ email, signIn, signOut }), [email, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}
