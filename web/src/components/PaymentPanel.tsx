// The top of the order page: what the customer can do now, for each payment state.
import {
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  Modal,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useState } from 'react';
import type { Order, SimulatedOutcome } from '@fena/shared';
import { useCancelOrder, useRequestRefund, useStartPayment } from '../api/queries';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { useNow } from '../hooks/useNow';
import { formatMoney, formatWhen } from '../lib/format';
import { formatCountdown, lastAttempt, paymentView, secondsLeft } from '../lib/order-state';

const MAILPIT_URL = import.meta.env['VITE_MAILPIT_URL'] ?? 'http://localhost:8025';

export function PaymentPanel({ order }: { order: Order }) {
  const now = useNow(order.paymentStatus === 'pending');
  const view = paymentView(order, now);
  const total = formatMoney(order.totalMinor, order.currency);

  switch (view) {
    case 'awaiting_payment':
      return <PayBox order={order} now={now} />;

    case 'processing':
      return (
        <Alert color="blue" variant="light" title="Waiting for the payment provider">
          <Group gap="sm">
            <Loader size="sm" />
            <Text size="sm">
              Your payment of {total} is being processed. This takes a few seconds.
            </Text>
          </Group>
        </Alert>
      );

    case 'window_closed':
      return (
        <Alert color="gray" variant="light" title="The payment window has closed">
          This order was not paid in time and will be cancelled in a moment. Its items and coupon go
          back to the shop.
        </Alert>
      );

    case 'expired':
      return (
        <Alert color="gray" variant="light" title="Order expired">
          <Stack gap={4}>
            <Text size="sm">
              Not paid within the payment window
              {order.expiredAt && ` (cancelled at ${formatWhen(order.expiredAt)})`}. The items and
              coupon were released.
            </Text>
            {order.refund?.reason === 'late_payment_after_expiry' && (
              <Text size="sm">
                A payment arrived after the order had expired, so it{' '}
                {order.refund.status === 'succeeded'
                  ? 'has been refunded'
                  : 'is being refunded automatically'}
                .
              </Text>
            )}
          </Stack>
        </Alert>
      );

    case 'cancelled':
      return (
        <Alert color="gray" variant="light" title="Order cancelled">
          You cancelled this order
          {order.cancelledAt && ` at ${formatWhen(order.cancelledAt)}`}. The items and coupon were
          released.
        </Alert>
      );

    case 'paid':
      return (
        <Stack gap="sm">
          <Alert color="teal" variant="light" title="Payment received">
            <Text size="sm">
              {total} paid{order.paidAt && ` at ${formatWhen(order.paidAt)}`}. Your order is
              confirmed.
            </Text>
            <EmailStatus order={order} />
          </Alert>
          <RefundButton order={order} />
        </Stack>
      );

    case 'refund_pending':
      return (
        <Alert color="grape" variant="light" title="Refund requested">
          <Group gap="sm">
            <Loader size="sm" color="grape" />
            <Text size="sm">
              Refunding {total}. The payment provider confirms in a few seconds.
            </Text>
          </Group>
        </Alert>
      );

    case 'refunded':
      return (
        <Alert color="grape" variant="light" title="Refunded">
          {total} was refunded{order.refundedAt && ` at ${formatWhen(order.refundedAt)}`}.
        </Alert>
      );
  }
}

function PayBox({ order, now }: { order: Order; now: Date }) {
  const [simulate, setSimulate] = useState<SimulatedOutcome>('success');
  const startPayment = useStartPayment(order.id);
  // One key per attempt: a new attempt starts after the previous one has a result.
  const idempotencyKey = useIdempotencyKey([order.paymentAttempts.length, simulate]);
  const left = secondsLeft(order, now);
  const previous = lastAttempt(order);
  const declined = previous?.status === 'failed' ? previous : undefined;

  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="baseline">
          <Title order={4}>Pay for your order</Title>
          <Text size="sm" c={left < 120 ? 'red' : 'dimmed'}>
            Time left: <b>{formatCountdown(left)}</b>
          </Text>
        </Group>

        {declined && (
          <Alert color="red" variant="light" p="xs">
            <Text size="sm">
              Payment declined: {declined.failureReason}. You can try again until{' '}
              {formatWhen(order.expiresAt)}.
            </Text>
          </Alert>
        )}

        <div>
          <Text size="xs" c="dimmed" mb={4}>
            Demo: there is no card form. Choose what the simulated payment provider will answer.
          </Text>
          <SegmentedControl
            fullWidth
            value={simulate}
            onChange={(value) => setSimulate(value as SimulatedOutcome)}
            data={[
              { value: 'success', label: 'Card approved' },
              { value: 'failure', label: 'Card declined' },
            ]}
          />
        </div>

        {startPayment.error && (
          <Alert color="red" variant="light" p="xs">
            <Text size="sm">{startPayment.error.message}</Text>
          </Alert>
        )}

        <Button
          size="md"
          loading={startPayment.isPending}
          onClick={() => startPayment.mutate({ simulate, idempotencyKey })}
        >
          Pay {formatMoney(order.totalMinor, order.currency)}
        </Button>
        <CancelOrderButton order={order} />
      </Stack>
    </Paper>
  );
}

function EmailStatus({ order }: { order: Order }) {
  const email = order.notifications.find((n) => n.type === 'order_confirmation');
  if (!email) return null;
  const inbox = (
    <Anchor href={MAILPIT_URL} target="_blank" rel="noreferrer" size="sm">
      Open the demo inbox
    </Anchor>
  );
  return (
    <Text size="sm" mt={4}>
      {email.status === 'sent' && (
        <>
          A confirmation email was sent to {order.customer.email}
          {email.sentAt && ` at ${formatWhen(email.sentAt)}`}. {inbox}
        </>
      )}
      {email.status === 'pending' &&
        (email.attempts === 0
          ? `Sending a confirmation email to ${order.customer.email}…`
          : `Sending the confirmation email failed ${email.attempts} time${email.attempts === 1 ? '' : 's'}; retrying…`)}
      {email.status === 'failed' &&
        'We could not send the confirmation email. Your order is confirmed; our team will follow up.'}
    </Text>
  );
}

function RefundButton({ order }: { order: Order }) {
  const [open, setOpen] = useState(false);
  const refund = useRequestRefund(order.id);
  const idempotencyKey = useIdempotencyKey(order.id);
  const total = formatMoney(order.totalMinor, order.currency);

  return (
    <>
      <Group justify="flex-end">
        <Button variant="default" onClick={() => setOpen(true)}>
          Request a refund
        </Button>
      </Group>
      <Modal opened={open} onClose={() => setOpen(false)} title="Refund this order?" centered>
        <Stack gap="sm">
          <Text size="sm">
            You get the full {total} back. This cannot be undone.
            {order.coupon && ` Coupon ${order.coupon.code} is single-use, so it is not given back.`}
          </Text>
          {refund.error && (
            <Alert color="red" variant="light" p="xs">
              <Text size="sm">{refund.error.message}</Text>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>
              Keep my order
            </Button>
            <Button
              color="red"
              loading={refund.isPending}
              onClick={() => refund.mutate({ idempotencyKey }, { onSuccess: () => setOpen(false) })}
            >
              Refund {total}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

/** Changed their mind before paying: release the items and coupon now, not after 10 minutes. */
function CancelOrderButton({ order }: { order: Order }) {
  const [open, setOpen] = useState(false);
  const cancelOrder = useCancelOrder(order.id);
  const idempotencyKey = useIdempotencyKey(order.id);

  return (
    <>
      <Button variant="subtle" color="gray" onClick={() => setOpen(true)}>
        Cancel order
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title="Cancel this order?" centered>
        <Stack gap="sm">
          <Text size="sm">
            The items go back on sale
            {order.coupon && ` and coupon ${order.coupon.code} can be used again`}. This cannot be
            undone.
          </Text>
          {cancelOrder.error && (
            <Alert color="red" variant="light" p="xs">
              <Text size="sm">{cancelOrder.error.message}</Text>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>
              Keep my order
            </Button>
            <Button
              color="red"
              loading={cancelOrder.isPending}
              onClick={() =>
                cancelOrder.mutate({ idempotencyKey }, { onSuccess: () => setOpen(false) })
              }
            >
              Cancel order
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
