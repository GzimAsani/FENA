// Everything that happened to the order, oldest first, as recorded by the server.
import { Text, Timeline } from '@mantine/core';
import type { OrderEvent } from '@fena/shared';
import { formatWhen } from '../lib/format';

const colorOf = (type: string) => {
  if (type === 'payment.succeeded' || type === 'email.sent') return 'teal';
  if (type.endsWith('.failed') || type === 'payment.needs_review') return 'red';
  if (type === 'order.expired' || type === 'payment.late') return 'gray';
  if (type.startsWith('refund.')) return 'grape';
  return 'blue';
};

export function OrderTimeline({ events }: { events: OrderEvent[] }) {
  return (
    <Timeline active={events.length - 1} bulletSize={14} lineWidth={2}>
      {events.map((event, i) => (
        <Timeline.Item key={`${event.createdAt}-${i}`} color={colorOf(event.type)}>
          <Text size="sm">{event.message}</Text>
          <Text size="xs" c="dimmed">
            {formatWhen(event.createdAt)}
          </Text>
        </Timeline.Item>
      ))}
    </Timeline>
  );
}
