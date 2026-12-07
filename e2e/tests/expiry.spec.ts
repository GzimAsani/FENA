// An unpaid order expires without the customer doing anything, and gives its stock and coupon back.
import { expect, test } from '@playwright/test';
import {
  addToCart,
  chooseCoupon,
  identifyAs,
  moveDeadlineToPast,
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

  await page.goto(`/orders/${orderId}`);
  await moveDeadlineToPast(orderId); // instead of waiting 10 minutes
  // The worker's expiry job cancels it; the open page notices on its own.
  await expect(page.getByText('Order expired', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Shop', exact: true }).click();
  await expect(productCard(page, 'Scented Candle')).toContainText('In stock (40)');
  await addToCart(page, 'Ceramic Mug');
  await page.getByLabel('Coupon').first().click();
  await expect(page.getByRole('option', { name: /^LOYAL50/ })).toBeEnabled();
});
