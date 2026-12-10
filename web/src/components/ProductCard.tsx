import { ActionIcon, Badge, Button, Card, Group, Stack, Text } from '@mantine/core';
import type { Product } from '@fena/shared';
import { maxOrderable } from '../cart/cart';
import { useCart } from '../cart/CartProvider';
import { categoryLabel, formatMoney } from '../lib/format';

export function ProductCard({ product }: { product: Product }) {
  const { cart, dispatch } = useCart();
  const max = maxOrderable(product);
  const quantity = cart.items.find((i) => i.productId === product.id)?.quantity ?? 0;
  const orderable = max > 0;

  return (
    <Card withBorder radius="md" padding="md" h="100%" opacity={orderable ? 1 : 0.6}>
      <Stack gap="xs" h="100%">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Text fw={600} lh={1.3}>
            {product.name}
          </Text>
          <Badge variant="light" color="gray" style={{ flexShrink: 0 }}>
            {categoryLabel(product.category)}
          </Badge>
        </Group>
        <Text size="sm" c="dimmed" style={{ flexGrow: 1 }}>
          {product.shortDescription}
        </Text>

        <Group justify="space-between" align="flex-end" wrap="nowrap">
          <div>
            {product.unitPriceMinor !== null ? (
              <>
                {/* What the customer pays per unit; the VAT-free price is for reference. */}
                {product.unitPriceInclVatMinor !== null && (
                  <Text fw={700} size="lg" lh={1.2}>
                    {formatMoney(product.unitPriceInclVatMinor, product.currency)}
                  </Text>
                )}
                <Text size="xs" c="dimmed">
                  {formatMoney(product.unitPriceMinor, product.currency)} excl. VAT
                </Text>
              </>
            ) : (
              <Text size="sm" c="dimmed">
                No {product.currency} price
              </Text>
            )}
            <Availability product={product} />
          </div>

          {orderable &&
            (quantity === 0 ? (
              <Button
                size="sm"
                style={{ flexShrink: 0 }}
                onClick={() => dispatch({ type: 'add', productId: product.id, max })}
              >
                Add
              </Button>
            ) : (
              <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
                <ActionIcon
                  variant="default"
                  aria-label={`One less ${product.name}`}
                  onClick={() =>
                    dispatch({
                      type: 'setQuantity',
                      productId: product.id,
                      quantity: quantity - 1,
                      max,
                    })
                  }
                >
                  −
                </ActionIcon>
                <Text w={28} ta="center" fw={600} aria-live="polite">
                  {quantity}
                </Text>
                <ActionIcon
                  variant="default"
                  aria-label={`One more ${product.name}`}
                  disabled={quantity >= max}
                  onClick={() => dispatch({ type: 'add', productId: product.id, max })}
                >
                  +
                </ActionIcon>
              </Group>
            ))}
        </Group>
      </Stack>
    </Card>
  );
}

function Availability({ product }: { product: Product }) {
  const line = (color: string, text: string) => (
    <Text size="xs" c={color} mt={2}>
      {text}
    </Text>
  );
  switch (product.availability) {
    case 'not_sold_in_currency':
      return line('dimmed', `Not sold in ${product.currency}`);
    case 'out_of_stock':
      return line('red', 'Out of stock');
    case 'backorder':
      return line('blue', 'Out of stock · order now, ships later');
    case 'in_stock':
      if (product.backorderAllowed && product.inStock <= 5) {
        return line('orange', `${product.inStock} in stock · more ship later`);
      }
      return product.inStock <= 3
        ? line('orange', `Only ${product.inStock} left`)
        : line('teal', `In stock (${product.inStock})`);
  }
}
