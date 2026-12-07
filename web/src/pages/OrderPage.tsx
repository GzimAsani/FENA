import {
  Alert,
  Badge,
  Center,
  Group,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useParams } from 'react-router';
import type { Order } from '@fena/shared';
import { useOrder } from '../api/queries';
import { ErrorState } from '../components/ErrorState';
import { PriceSummary } from '../components/PriceSummary';
import { formatDateTime, formatMoney, formatTime, paymentStatusLabel } from '../lib/format';

export function OrderPage() {
  const { orderId = '' } = useParams();
  const order = useOrder(orderId);

  if (order.isPending) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  if (order.isError) {
    return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;
  }
  return <OrderDetails order={order.data} />;
}

function OrderDetails({ order }: { order: Order }) {
  const status = paymentStatusLabel[order.paymentStatus];
  return (
    <Stack maw={760} mx="auto" gap="lg">
      <div>
        <Group gap="sm">
          <Title order={2}>Order #{order.number}</Title>
          <Badge color={status.color} variant="light" size="lg">
            {status.label}
          </Badge>
        </Group>
        <Text c="dimmed" size="sm">
          Placed {formatDateTime(order.createdAt)} · {order.customer.name} · {order.customer.email}
        </Text>
      </div>

      {order.paymentStatus === 'pending' && (
        <Alert color="yellow" variant="light" title="Awaiting payment">
          Your items and coupon are reserved until {formatTime(order.expiresAt)}. Unpaid orders are
          cancelled after that.
        </Alert>
      )}

      <Paper withBorder radius="md" p="md">
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Item</Table.Th>
              <Table.Th ta="right">Qty</Table.Th>
              <Table.Th ta="right">Price</Table.Th>
              <Table.Th ta="right">Amount</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {order.lines.map((line) => (
              <Table.Tr key={line.productId}>
                <Table.Td>
                  <Text size="sm">{line.productName}</Text>
                  {line.backorderedQuantity > 0 && (
                    <Text size="xs" c="blue">
                      {line.backorderedQuantity} of these will ship later (backorder)
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right">{line.quantity}</Table.Td>
                <Table.Td ta="right">{formatMoney(line.unitPriceMinor, order.currency)}</Table.Td>
                <Table.Td ta="right">{formatMoney(line.netMinor, order.currency)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Stack mt="md" maw={360} ml="auto">
          <PriceSummary
            priced={order}
            totalLabel={order.paymentStatus === 'pending' ? 'To pay' : 'Total'}
          />
        </Stack>
      </Paper>
    </Stack>
  );
}
