import {
  Affix,
  Box,
  Button,
  Center,
  Drawer,
  Grid,
  Loader,
  SimpleGrid,
  Text,
  Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useCart } from '../cart/CartProvider';
import { useCustomer, useProducts } from '../api/queries';
import { useCustomerProfile } from '../components/AppLayout';
import { CartPanel } from '../components/CartPanel';
import { ErrorState } from '../components/ErrorState';
import { ProductCard } from '../components/ProductCard';
import { countryName, formatVatRate } from '../lib/format';

export function ShopPage() {
  const customer = useCustomerProfile();
  const products = useProducts(customer.orderCurrency, customer.deliveryCountry);
  // Opening the shop reloads the coupons too: since the last visit an order may have reserved,
  // used or (on expiry) released one.
  useCustomer(customer.email);
  const { cart } = useCart();
  const [cartOpen, cartDrawer] = useDisclosure(false);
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
          Prices in {customer.orderCurrency}, including {formatVatRate(customer.vatRateBps)} VAT for
          delivery to {countryName[customer.deliveryCountry]}.
        </Text>
        <SimpleGrid cols={{ base: 1, xs: 2, lg: 3 }} spacing="md">
          {products.data.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </SimpleGrid>
      </Grid.Col>
      {/* Wide screens: the cart sits next to the catalogue and stays in view while scrolling. */}
      <Grid.Col span={4} visibleFrom="md">
        <Box pos="sticky" top={76}>
          <CartPanel products={products.data} />
        </Box>
      </Grid.Col>

      {/* Phones: a bar opens the whole cart in a drawer. (Scrolling to a cart below the catalogue
          was unreliable: the cart grows when its price quote arrives, and the end of it, with
          "Place order", could land below the screen.) */}
      {itemCount > 0 && (
        <>
          {/* Room at the bottom, so the bar never covers the last product. */}
          <Grid.Col span={12} h={72} hiddenFrom="md" />
          <Affix position={{ bottom: 16, left: 16, right: 16 }} hiddenFrom="md">
            <Button
              fullWidth
              size="md"
              style={{ boxShadow: 'var(--mantine-shadow-md)' }}
              onClick={cartDrawer.open}
            >
              View cart ({itemCount} {itemCount === 1 ? 'item' : 'items'})
            </Button>
          </Affix>
          <Drawer
            opened={cartOpen}
            onClose={cartDrawer.close}
            position="bottom"
            size="auto"
            withCloseButton={false}
            hiddenFrom="md"
            styles={{ content: { height: 'auto', maxHeight: '90dvh' } }} // fits the cart; a long one scrolls inside
          >
            <CartPanel products={products.data} />
          </Drawer>
        </>
      )}
    </Grid>
  );
}
