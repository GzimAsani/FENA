import { Center, Grid, Group, Loader, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { useParams } from 'react-router';
import type { Order } from '@fena/shared';
import { useOrder } from '../api/queries';
import { ErrorState } from '../components/ErrorState';
import { OrderTimeline } from '../components/OrderTimeline';
import { PaymentPanel } from '../components/PaymentPanel';
import { PaymentStatusBadge } from '../components/PaymentStatusBadge';
import { PriceSummary } from '../components/PriceSummary';
import { formatDateTime, formatMoney } from '../lib/format';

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
  return (
    <Stack gap="lg">
      <div>
        <Group gap="sm">
          <Title order={2}>Order #{order.number}</Title>
          <PaymentStatusBadge status={order.paymentStatus} size="lg" />
        </Group>
        <Text c="dimmed" size="sm">
          Placed {formatDateTime(order.createdAt)} · {order.customer.name} · {order.customer.email}
        </Text>
      </div>

      <Grid gap="lg">
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Stack gap="lg">
            <PaymentPanel order={order} />
            <Paper withBorder radius="md" p="md">
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Item</Table.Th>
                    <Table.Th ta="right">Qty</Table.Th>
                    <Table.Th ta="right" visibleFrom="xs">
                      Price
                    </Table.Th>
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
                      <Table.Td ta="right" visibleFrom="xs">
                        {formatMoney(line.unitPriceMinor, order.currency)}
                      </Table.Td>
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
        </Grid.Col>

        <Grid.Col span={{ base: 12, md: 5 }}>
          <Paper withBorder radius="md" p="md">
            <Title order={4} mb="md">
              What happened
            </Title>
            <OrderTimeline events={order.events} />
          </Paper>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}
