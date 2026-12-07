// The order confirmation email: built only from the order's own snapshot (prices, VAT rate, coupon
// as they were at purchase), so it always matches what the customer paid.
import type { Order } from '@fena/shared';
import { formatMoney } from '../orders/orders.service.js';

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const percent = (bps: number) => `${bps / 100}%`;

export function renderOrderConfirmation(order: Order): EmailContent {
  const money = (minor: number) => formatMoney(minor, order.currency);
  const firstName = order.customer.name.split(' ')[0] ?? order.customer.name;

  const lines = order.lines.map((l) => ({
    name: l.productName,
    detail: `${l.quantity} × ${money(l.unitPriceMinor)}`,
    backorder:
      l.backorderedQuantity > 0
        ? `${l.backorderedQuantity} of these will ship later (backorder)`
        : null,
    net: money(l.netMinor),
  }));
  const totals: Array<[string, string]> = [
    ['Subtotal', money(order.subtotalMinor)],
    ...(order.coupon
      ? ([
          [
            `Discount (${order.coupon.code}, ${order.coupon.discountPercentage}%${order.coupon.category ? ` on ${order.coupon.category}` : ''})`,
            `−${money(order.discountMinor)}`,
          ],
        ] as Array<[string, string]>)
      : []),
    [`VAT (${percent(order.vatRateBps)}, ${order.deliveryCountry})`, money(order.vatMinor)],
    ['Total paid', money(order.totalMinor)],
  ];

  const subject = `Order #${order.number} confirmed`;

  const text = [
    `Hi ${firstName},`,
    '',
    `Thank you for your order. We have received your payment and your order #${order.number} is confirmed.`,
    '',
    ...lines.flatMap((l) => [
      `- ${l.name}: ${l.detail} = ${l.net}`,
      ...(l.backorder ? [`  ${l.backorder}`] : []),
    ]),
    '',
    ...totals.map(([label, value]) => `${label}: ${value}`),
    '',
    'Fena Shop',
  ].join('\n');

  const row = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:4px 12px 4px 0">${bold ? `<strong>${label}</strong>` : label}</td>` +
    `<td style="padding:4px 0;text-align:right">${bold ? `<strong>${value}</strong>` : value}</td></tr>`;

  const html = `<!DOCTYPE html>
<html lang="en"><body style="font-family:Arial,sans-serif;color:#1a1a1a;max-width:560px">
<p>Hi ${escapeHtml(firstName)},</p>
<p>Thank you for your order. We have received your payment and your order <strong>#${order.number}</strong> is confirmed.</p>
<table style="border-collapse:collapse;width:100%">
${lines
  .map((l) =>
    row(
      `${escapeHtml(l.name)}<br><small>${escapeHtml(l.detail)}${l.backorder ? `<br>${escapeHtml(l.backorder)}` : ''}</small>`,
      escapeHtml(l.net),
    ),
  )
  .join('\n')}
</table>
<hr>
<table style="border-collapse:collapse;width:100%">
${totals.map(([label, value], i) => row(escapeHtml(label), escapeHtml(value), i === totals.length - 1)).join('\n')}
</table>
<p>Fena Shop</p>
</body></html>`;

  return { subject, text, html };
}
