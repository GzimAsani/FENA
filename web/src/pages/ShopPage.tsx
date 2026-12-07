import { Affix, Box, Button, Center, Grid, Loader, SimpleGrid, Text, Title } from '@mantine/core';
import { useInViewport, useMergedRef } from '@mantine/hooks';
import { useRef } from 'react';
import { useCart } from '../cart/CartProvider';
import { useCustomer, useProducts } from '../api/queries';
import { useCustomerProfile } from '../components/AppLayout';
import { CartPanel } from '../components/CartPanel';
import { ErrorState } from '../components/ErrorState';
import { ProductCard } from '../components/ProductCard';
import { countryName, formatVatRate } from '../lib/format';

export function ShopPage() {
  const customer = useCustomerProfile();
  const products = useProducts(customer.orderCurrency);
  // Opening the shop reloads the coupons too: since the last visit an order may have reserved,
  // used or (on expiry) released one.
  useCustomer(customer.email);
  const { cart } = useCart();
  const cartRef = useRef<HTMLDivElement>(null);
  const { ref: cartVisibleRef, inViewport: cartVisible } = useInViewport<HTMLDivElement>();
  const cartRefs = useMergedRef(cartRef, cartVisibleRef);
  const itemCount = cart.items.reduce((sum, i) => sum + i.quantity, 0);

  if (products.isPending) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  if (products.isError) {
    return <ErrorState error={products.error} onRetry={() => void products.refetch()} />;
  }

  return (
    <Grid gap="lg">
      <Grid.Col span={{ base: 12, md: 8 }}>
        <Title order={2}>Shop</Title>
        <Text c="dimmed" size="sm" mb="md">
          Prices in {customer.orderCurrency}, excluding VAT. Delivery to{' '}
          {countryName[customer.deliveryCountry]}: {formatVatRate(customer.vatRateBps)} VAT is added
          at checkout.
        </Text>
        <SimpleGrid cols={{ base: 1, xs: 2, lg: 3 }} spacing="md">
          {products.data.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </SimpleGrid>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 4 }}>
        {/* On wide screens the cart stays in view while scrolling the catalogue. On phones it
            sits below the products, where sticky has no effect. */}
        <Box pos="sticky" top={76} ref={cartRefs} style={{ scrollMarginTop: 76 }}>
          <CartPanel products={products.data} />
        </Box>
      </Grid.Col>

      {/* Phones: the cart is below the whole catalogue, so keep a way to reach it. */}
      {itemCount > 0 && !cartVisible && (
        <Affix position={{ bottom: 16, left: 16, right: 16 }} hiddenFrom="md">
          <Button
            fullWidth
            size="md"
            style={{ boxShadow: 'var(--mantine-shadow-md)' }}
            onClick={() => cartRef.current?.scrollIntoView({ behavior: 'smooth' })}
          >
            View cart ({itemCount} {itemCount === 1 ? 'item' : 'items'})
          </Button>
        </Affix>
      )}
    </Grid>
  );
}
