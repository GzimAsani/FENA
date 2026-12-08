// The README screenshots: the shop with a priced cart, the order page with its live timeline, and
// the cart on a phone. Written to docs/images/.
import { expect, test } from '@playwright/test';
import { addToCart, cart, chooseCoupon, identifyAs, pay, placeOrder } from '../tests/helpers.js';

const image = (name: string) => `../docs/images/${name}.jpg`;
const jpeg = { type: 'jpeg', quality: 80 } as const;

test.use({ viewport: { width: 1440, height: 900 } });

test('shop and order page', async ({ page }) => {
  await identifyAs(page, 'Alice Morgan');
  await addToCart(page, 'Oak Dining Table');
  await addToCart(page, 'Wireless Headphones');
  await addToCart(page, 'Standing Desk', 4);
  await chooseCoupon(page, 'FURNITURE20');
  await expect(cart(page)).toContainText('2 of these will ship later');
  await expect(page.getByRole('button', { name: /Place order ·/ })).toBeEnabled();
  await page.screenshot({ path: image('shop'), ...jpeg });

  await placeOrder(page);
  await pay(page, 'Card declined');
  await expect(page.getByText(/Payment declined/)).toBeVisible();
  await pay(page, 'Card approved');
  await expect(page.getByText(/A confirmation email was sent/)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.screenshot({ path: image('order'), ...jpeg });
});

test('cart on a phone', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await identifyAs(page, 'Seán Murphy');
  await addToCart(page, 'Ceramic Mug', 2);
  await addToCart(page, 'Wireless Headphones');
  await page.getByRole('button', { name: /View cart/ }).click();
  await expect(page.getByRole('button', { name: /Place order ·/ })).toBeEnabled();
  await page.waitForTimeout(400); // let the drawer finish sliding in
  await page.screenshot({ path: image('phone'), ...jpeg });
  await context.close();
});
