import { Anchor, Button, Center, Loader, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { Link, useNavigate } from 'react-router';
import { useCustomerOrders } from '../api/queries';
import { useCustomerProfile } from '../components/AppLayout';
import { ErrorState } from '../components/ErrorState';
import { PaymentStatusBadge } from '../components/PaymentStatusBadge';
import { formatDateTime, formatMoney } from '../lib/format';

export function OrdersPage() {
  const customer = useCustomerProfile();
  const orders = useCustomerOrders(customer.id);
  const navigate = useNavigate();

  if (orders.isPending) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  if (orders.isError) {
    return <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />;
  }

  return (
    <Stack gap="md">
      <Title order={2}>My orders</Title>
      {orders.data.length === 0 ? (
        <Paper withBorder radius="md" p="xl">
          <Stack align="center" gap="sm">
            <Text c="dimmed">You have no orders yet.</Text>
            <Button component={Link} to="/shop" variant="light">
              Go to the shop
            </Button>
          </Stack>
        </Paper>
      ) : (
        <Paper withBorder radius="md">
          <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Order</Table.Th>
                <Table.Th visibleFrom="sm">Placed</Table.Th>
                <Table.Th ta="right" visibleFrom="sm">
                  Items
                </Table.Th>
                <Table.Th ta="right">Total</Table.Th>
                <Table.Th>Status</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {orders.data.map((order) => (
                <Table.Tr
                  key={order.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => void navigate(`/orders/${order.id}`)}
                >
                  <Table.Td>
                    {/* A real link too, for keyboard users and "open in new tab". */}
                    <Anchor component={Link} to={`/orders/${order.id}`} fw={600}>
                      #{order.number}
                    </Anchor>
                  </Table.Td>
                  <Table.Td visibleFrom="sm">{formatDateTime(order.createdAt)}</Table.Td>
                  <Table.Td ta="right" visibleFrom="sm">
                    {order.itemCount}
                  </Table.Td>
                  <Table.Td ta="right">{formatMoney(order.totalMinor, order.currency)}</Table.Td>
                  <Table.Td>
                    <PaymentStatusBadge status={order.paymentStatus} />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}
