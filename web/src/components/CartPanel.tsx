// The cart: quantities and a coupon, priced live by the server, and "Place order".
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Loader,
  Paper,
  Select,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import type { Product, QuoteRequest } from '@fena/shared';
import { ApiError } from '../api/client';
import { useCreateOrder, useQuote } from '../api/queries';
import { maxOrderable, toQuoteRequest } from '../cart/cart';
import { useCart } from '../cart/CartProvider';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { couponUnavailableReason, describeDiscount, formatMoney } from '../lib/format';
import { useCustomerProfile } from './AppLayout';
import { PriceSummary } from './PriceSummary';

export function CartPanel({ products }: { products: Product[] }) {
  const customer = useCustomerProfile();
  const { cart, dispatch } = useCart();
  const navigate = useNavigate();
  const createOrder = useCreateOrder();

  // Price the cart once the customer stops clicking (+ + +), not on every click.
  const requestJson = JSON.stringify(toQuoteRequest(customer.email, cart));
  const [debouncedJson] = useDebouncedValue(requestJson, 250);
  const request = useMemo(() => JSON.parse(debouncedJson) as QuoteRequest | null, [debouncedJson]);
  const quote = useQuote(request);
  const idempotencyKey = useIdempotencyKey(requestJson);

  const productById = new Map(products.map((p) => [p.id, p]));
  const quoteUpToDate =
    debouncedJson === requestJson && !quote.isPlaceholderData && !quote.isFetching;
  const quoteError = quote.error instanceof ApiError ? quote.error : null;
  const couponError = quoteError?.code.startsWith('COUPON_') ? quoteError.message : null;

  const placeOrder = () => {
    const current = toQuoteRequest(customer.email, cart);
    if (!current) return;
    createOrder.mutate(
      { request: current, idempotencyKey },
      {
        onSuccess: (order) => {
          dispatch({ type: 'clear' });
          void navigate(`/orders/${order.id}`);
        },
      },
    );
  };

  if (cart.items.length === 0) {
    return (
      <Paper withBorder radius="md" p="md">
        <Title order={4}>Your cart</Title>
        <Text size="sm" c="dimmed" mt="xs">
          Your cart is empty. Add something from the shop.
        </Text>
      </Paper>
    );
  }

  const coupons = customer.coupons.map((c) => {
    const reason = couponUnavailableReason(c);
    return {
      value: c.code,
      label: `${c.code} · ${describeDiscount(c)}${reason ? ` (${reason})` : ''}`,
      disabled: reason !== null,
    };
  });

  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="md">
        <Title order={4}>Your cart</Title>

        <Stack gap="sm">
          {cart.items.map((item) => {
            const product = productById.get(item.productId);
            const line = quote.data?.lines.find((l) => l.productId === item.productId);
            const max = product ? maxOrderable(product) : item.quantity;
            return (
              <div key={item.productId}>
                <Group justify="space-between" wrap="nowrap" align="flex-start">
                  <Text size="sm" fw={500}>
                    {product?.name ?? item.productId}
                  </Text>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="sm"
                    aria-label={`Remove ${product?.name ?? 'item'}`}
                    onClick={() => dispatch({ type: 'remove', productId: item.productId })}
                  >
                    ✕
                  </ActionIcon>
                </Group>
                <Group justify="space-between" wrap="nowrap">
                  <Group gap={4} wrap="nowrap">
                    <ActionIcon
                      variant="default"
                      size="sm"
                      aria-label="One less"
                      onClick={() =>
                        dispatch({
                          type: 'setQuantity',
                          productId: item.productId,
                          quantity: item.quantity - 1,
                          max,
                        })
                      }
                    >
                      −
                    </ActionIcon>
                    <Text size="sm" w={24} ta="center">
                      {item.quantity}
                    </Text>
                    <ActionIcon
                      variant="default"
                      size="sm"
                      aria-label="One more"
                      disabled={item.quantity >= max}
                      onClick={() => dispatch({ type: 'add', productId: item.productId, max })}
                    >
                      +
                    </ActionIcon>
                    {line && (
                      <Text size="xs" c="dimmed" ml={4}>
                        × {formatMoney(line.unitPriceMinor, customer.orderCurrency)}
                      </Text>
                    )}
                  </Group>
                  {line && (
                    <Text size="sm">{formatMoney(line.netMinor, customer.orderCurrency)}</Text>
                  )}
                </Group>
                {line && line.backorderedQuantity > 0 && (
                  <Text size="xs" c="blue" mt={2}>
                    {line.backorderedQuantity} of these will ship later (backorder)
                  </Text>
                )}
              </div>
            );
          })}
        </Stack>

        <Select
          label="Coupon"
          placeholder={customer.coupons.length ? 'No coupon' : 'You have no coupons'}
          data={coupons}
          value={cart.couponCode}
          onChange={(code) => dispatch({ type: 'setCoupon', couponCode: code })}
          clearable
          disabled={customer.coupons.length === 0}
          error={couponError}
          // Inside the cart, not a page-level layer: on phones the cart is in a drawer, and a list
          // opened outside it would sit behind the drawer, out of reach.
          comboboxProps={{ withinPortal: false }}
        />

        {quoteError && !couponError && (
          <Alert color="red" variant="light" p="xs">
            <Text size="sm">{quoteError.message}</Text>
          </Alert>
        )}

        {quote.data && !quoteError && (
          <div style={{ position: 'relative', opacity: quoteUpToDate ? 1 : 0.5 }}>
            <PriceSummary priced={quote.data} />
          </div>
        )}
        {!quote.data && quote.isFetching && (
          <Group justify="center">
            <Loader size="sm" />
          </Group>
        )}

        {createOrder.error && (
          <Alert color="red" variant="light" title="The order was not placed">
            <Text size="sm">{createOrder.error.message}</Text>
          </Alert>
        )}

        <Button
          size="md"
          fullWidth
          onClick={placeOrder}
          loading={createOrder.isPending}
          disabled={!quote.data || quoteError !== null || !quoteUpToDate}
        >
          {quote.data && !quoteError
            ? `Place order · ${formatMoney(quote.data.totalMinor, quote.data.currency)}`
            : 'Place order'}
        </Button>
        <Text size="xs" c="dimmed" ta="center">
          Items and coupon are reserved for you while you pay.
        </Text>
      </Stack>
    </Paper>
  );
}
