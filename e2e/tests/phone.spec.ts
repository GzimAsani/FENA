// The same shop on a phone-sized screen: the cart sits below the catalogue.
import { expect, test } from '@playwright/test';
import { addToCart, identifyAs, pay, placeOrder } from './helpers.js';

test.use({ viewport: { width: 390, height: 844 } });

test('a customer can shop and pay on a phone', async ({ page }) => {
  await identifyAs(page, 'Seán Murphy');
  await expect(page.getByText('including 23% VAT for delivery to Ireland')).toBeVisible();

  await addToCart(page, 'Ceramic Mug');
  // The bar opens the whole cart, so the total and "Place order" are always on screen.
  await page.getByRole('button', { name: 'View cart (1 item)' }).click();
  const placeOrderButton = page.getByRole('button', { name: 'Place order · €18.44' });
  await expect(placeOrderButton).toBeInViewport({ ratio: 1 });

  await placeOrder(page);
  await pay(page, 'Card approved');
  await expect(page.getByText('Payment received')).toBeVisible();
});
