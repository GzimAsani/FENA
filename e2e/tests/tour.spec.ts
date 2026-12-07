// The README tour, end to end: identify → shop → checkout → declined → paid → email → refund.
import { expect, test } from '@playwright/test';
import {
  addToCart,
  cart,
  chooseCoupon,
  confirmationEmails,
  identifyAs,
  pay,
  placeOrder,
  productCard,
} from './helpers.js';

test('an unknown email cannot shop', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(
    page.getByText('We could not find a customer with this email address'),
  ).toBeVisible();
});

test('Alice orders, pays after a declined card, gets the email and is refunded', async ({
  page,
}) => {
  await identifyAs(page, 'Alice Morgan');

  // Prices include her delivery country's VAT (UK, 20%).
  await expect(page.getByText('including 20% VAT for delivery to United Kingdom')).toBeVisible();
  await expect(productCard(page, 'Ceramic Mug')).toContainText('£15.59');
  await expect(productCard(page, 'Ceramic Mug')).toContainText('£12.99 excl. VAT');

  // A furniture coupon discounts the table (£499.00 × 20%), not the headphones.
  await addToCart(page, 'Oak Dining Table');
  await addToCart(page, 'Wireless Headphones');
  await chooseCoupon(page, 'FURNITURE20');
  await expect(cart(page)).toContainText('−£99.80');

  // 4 desks with 2 in stock: 2 are backordered.
  await addToCart(page, 'Standing Desk', 4);
  await expect(cart(page)).toContainText('2 of these will ship later (backorder)');

  const orderId = await placeOrder(page);
  await expect(page.getByText(/Time left/)).toBeVisible();

  // The mock provider declines, answering by signed webhook; the page follows by polling.
  await pay(page, 'Card declined');
  await expect(page.getByText(/Payment declined: Card declined \(simulated\)/)).toBeVisible();

  await pay(page, 'Card approved');
  await expect(page.getByText('Payment received')).toBeVisible();
  await expect(page.getByText(/A confirmation email was sent to alice@example.com/)).toBeVisible();

  // Exactly one confirmation email arrived, to Alice.
  const emails = await confirmationEmails(orderId);
  expect(emails).toHaveLength(1);
  expect(emails[0]?.To[0]?.Address).toBe('alice@example.com');

  // Full refund, confirmed by the provider.
  await page.getByRole('button', { name: 'Request a refund' }).click();
  await expect(page.getByText(/Coupon FURNITURE20 is single-use/)).toBeVisible();
  await page.getByRole('button', { name: /^Refund / }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'was refunded' })).toBeVisible();
  await expect(
    page.getByText(/Refund of £[\d,.]+ completed\. 2 backordered units were cancelled\./),
  ).toBeVisible();

  // The order history shows the final status.
  await page.getByRole('link', { name: 'My orders' }).click();
  await expect(page.getByRole('row', { name: /Refunded/ })).toBeVisible();
});
