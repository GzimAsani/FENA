// Subtotal, discount, VAT and total, exactly as the server priced them. Used for the cart's quote
// and for a placed order, so the customer sees the same breakdown before and after checkout.
import { Divider, Group, Stack, Text } from '@mantine/core';
import type { QuoteResponse } from '@fena/shared';
import { describeDiscount, formatMoney, formatVatRate } from '../lib/format';

type Priced = Pick<
  QuoteResponse,
  | 'currency'
  | 'deliveryCountry'
  | 'vatRateBps'
  | 'coupon'
  | 'subtotalMinor'
  | 'discountMinor'
  | 'vatMinor'
  | 'totalMinor'
>;

export function PriceSummary({
  priced,
  totalLabel = 'Total',
}: {
  priced: Priced;
  totalLabel?: string;
}) {
  const money = (minor: number) => formatMoney(minor, priced.currency);
  return (
    <Stack gap={6}>
      <Row label="Subtotal (excl. VAT)" value={money(priced.subtotalMinor)} />
      {priced.coupon && (
        <Row
          label={`Discount ${priced.coupon.code} (${describeDiscount(priced.coupon)})`}
          value={`−${money(priced.discountMinor)}`}
          color="teal"
        />
      )}
      <Row
        label={`VAT ${formatVatRate(priced.vatRateBps)} (${priced.deliveryCountry})`}
        value={money(priced.vatMinor)}
      />
      <Divider my={4} />
      <Group justify="space-between" wrap="nowrap">
        <Text fw={700}>{totalLabel}</Text>
        <Text fw={700} size="lg">
          {money(priced.totalMinor)}
        </Text>
      </Group>
    </Stack>
  );
}

function Row({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm">
      <Text size="sm" c={color ?? 'dimmed'}>
        {label}
      </Text>
      <Text size="sm" c={color} style={{ whiteSpace: 'nowrap' }}>
        {value}
      </Text>
    </Group>
  );
}
