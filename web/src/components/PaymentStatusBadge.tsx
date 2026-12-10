import { Badge, type BadgeProps } from '@mantine/core';
import type { PaymentStatus } from '@fena/shared';
import { paymentStatusLabel } from '../lib/format';

export function PaymentStatusBadge({
  status,
  ...props
}: { status: PaymentStatus } & Omit<BadgeProps, 'color' | 'children'>) {
  const { label, color } = paymentStatusLabel[status];
  return (
    <Badge color={color} variant="light" {...props}>
      {label}
    </Badge>
  );
}
