// Unpaid orders end without payment: they expire on their own, or the customer cancels them.
// Either way the stock and the coupon come back.
import { expect, test } from '@playwright/test';
import {
  addToCart,
  chooseCoupon,
  couponField,
  identifyAs,
  moveDeadlineToSoon,
  openCart,
  placeOrder,
  productCard,
} from './helpers.js';

test('an unpaid order expires and releases its stock and coupon', async ({ page }) => {
  await identifyAs(page, 'Tom Clarke');
  await expect(productCard(page, 'Scented Candle')).toContainText('In stock (40)');

  await addToCart(page, 'Scented Candle', 3);
  await chooseCoupon(page, 'LOYAL50');
  const orderId = await placeOrder(page);

  // While it waits for payment, the stock and the coupon are held for this order.
  await page.getByRole('link', { name: 'Shop', exact: true }).click();
  await expect(productCard(page, 'Scented Candle')).toContainText('In stock (37)');

  await moveDeadlineToSoon(orderId); // instead of waiting 10 minutes
  await page.goto(`/orders/${orderId}`);
  await expect(page.getByRole('button', { name: /^Pay / })).toBeVisible(); // still payable
  // The page sleeps until the deadline, then sees the worker's expiry job cancel the order.
  await expect(page.getByText('Order expired', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Shop', exact: true }).click();
  await expect(productCard(page, 'Scented Candle')).toContainText('In stock (40)');
  await addToCart(page, 'Ceramic Mug');
  await openCart(page);
  await couponField(page).click();
  await expect(page.getByRole('option', { name: /^LOYAL50/ })).toBeEnabled();
});

test('a customer cancels an unpaid order and the last item is for sale again', async ({ page }) => {
  await identifyAs(page, 'Conor Byrne');
  await expect(productCard(page, 'Walnut Bookshelf')).toContainText('Only 1 left');

  await addToCart(page, 'Walnut Bookshelf');
  const orderId = await placeOrder(page);

  // While the order holds it, nobody else can buy the bookshelf.
  await page.getByRole('link', { name: 'Shop', exact: true }).click();
  await expect(productCard(page, 'Walnut Bookshelf')).toContainText('Out of stock');

  await page.goto(`/orders/${orderId}`);
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByText('Order cancelled', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Shop', exact: true }).click();
  await expect(productCard(page, 'Walnut Bookshelf')).toContainText('Only 1 left');
});
