// The frame around every page for an identified customer: header with who is shopping, and the
// customer's cart. Without a known customer, it sends the visitor to the identify page.
import {
  Anchor,
  AppShell,
  Badge,
  Button,
  Center,
  Container,
  Group,
  Loader,
  Text,
} from '@mantine/core';
import { useEffect } from 'react';
import { Link, Navigate, Outlet, useNavigate, useOutletContext } from 'react-router';
import type { CustomerProfile } from '@fena/shared';
import { ApiError } from '../api/client';
import { useCustomer } from '../api/queries';
import { CartProvider } from '../cart/CartProvider';
import { useSession } from '../session/session';
import { ErrorState } from './ErrorState';

export function AppLayout() {
  const { email, signOut } = useSession();
  const customer = useCustomer(email);
  const navigate = useNavigate();

  // The remembered email no longer matches a customer (e.g. the database was re-seeded).
  const unknownCustomer = customer.error instanceof ApiError && customer.error.status === 404;
  useEffect(() => {
    if (unknownCustomer) signOut();
  }, [unknownCustomer, signOut]);

  if (!email || unknownCustomer) return <Navigate to="/" replace />;

  const switchCustomer = () => {
    signOut();
    void navigate('/');
  };

  return (
    <AppShell header={{ height: 60 }} padding="md">
      <AppShell.Header>
        <Container size="xl" h="100%">
          <Group h="100%" justify="space-between" wrap="nowrap">
            <Anchor component={Link} to="/shop" underline="never" c="inherit">
              <Text fw={800} size="lg">
                Fena Shop
              </Text>
            </Anchor>
            {customer.data && (
              <Group gap="sm" wrap="nowrap">
                <Text size="sm" visibleFrom="xs" truncate>
                  {customer.data.name}
                </Text>
                <Badge variant="light" visibleFrom="xs">
                  {customer.data.deliveryCountry} · {customer.data.orderCurrency}
                </Badge>
                <Button variant="subtle" size="compact-sm" onClick={switchCustomer}>
                  Switch customer
                </Button>
              </Group>
            )}
          </Group>
        </Container>
      </AppShell.Header>

      <AppShell.Main>
        <Container size="xl">
          {customer.isPending ? (
            <Center py="xl">
              <Loader />
            </Center>
          ) : customer.isError ? (
            <ErrorState error={customer.error} onRetry={() => void customer.refetch()} />
          ) : (
            <CartProvider key={email} email={email}>
              <Outlet context={customer.data} />
            </CartProvider>
          )}
        </Container>
      </AppShell.Main>
    </AppShell>
  );
}

/** The identified customer's profile, for pages inside the layout. */
export const useCustomerProfile = () => useOutletContext<CustomerProfile>();
