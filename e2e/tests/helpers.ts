// Drive the shop the way a customer does: by visible text, labels and roles.
import { expect, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E } from '../env.js';

/** "Who's shopping?" → one of the demo customers → the shop. */
export async function identifyAs(page: Page, name: string) {
  await page.goto('/');
  await page.getByText(name, { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Shop' })).toBeVisible();
}

export const productCard = (page: Page, name: string) =>
  page.locator('.mantine-Card-root', { hasText: name });

/** Adds a product and then presses + until the quantity is reached. */
export async function addToCart(page: Page, product: string, quantity = 1) {
  const card = productCard(page, product);
  await card.getByRole('button', { name: 'Add' }).click();
  for (let i = 1; i < quantity; i++) {
    await card.getByRole('button', { name: `One more ${product}` }).click();
  }
}

/**
 * On a phone the cart is in a drawer behind the "View cart" bar; open it the way a customer would.
 * On a wide screen the cart is always on the page, and this does nothing.
 */
export async function openCart(page: Page) {
  const drawer = page.getByRole('dialog').filter({ hasText: 'Your cart' });
  if (await drawer.isVisible()) return;
  const viewCart = page.getByRole('button', { name: /^View cart/ });
  if (await viewCart.isVisible()) {
    await viewCart.click();
    await expect(drawer).toBeVisible();
  }
}

/** The coupon field the customer can see (on a phone, the wide-screen cart is hidden but present). */
export const couponField = (page: Page) =>
  page.getByLabel('Coupon').filter({ visible: true }).first();

export async function chooseCoupon(page: Page, code: string) {
  await openCart(page);
  await couponField(page).click();
  await page.getByRole('option', { name: new RegExp(`^${code}`) }).click();
}

export const cart = (page: Page) =>
  page.locator('.mantine-Paper-root', { hasText: 'Your cart' }).filter({ visible: true });

/** Places the order once the server's quote is up to date; returns the new order's id. */
export async function placeOrder(page: Page): Promise<string> {
  await openCart(page);
  const button = page.getByRole('button', { name: /Place order ·/ });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('heading', { name: /Order #\d+/ })).toBeVisible();
  return page.url().split('/').pop()!;
}

export async function pay(page: Page, outcome: 'Card approved' | 'Card declined') {
  await page.getByText(outcome, { exact: true }).click();
  await page.getByRole('button', { name: /^Pay / }).click();
}

/**
 * Brings an order's payment deadline to a few seconds from now, instead of waiting 10 minutes.
 * Call it before opening the order page, so the page knows the deadline, as it would for a real
 * order. Everything after that (the page waking at the deadline, the expiry job, releasing stock
 * and coupon) runs for real.
 */
export async function moveDeadlineToSoon(orderId: string, seconds = 3) {
  const db = new pg.Client({ connectionString: E2E.databaseUrl });
  await db.connect();
  try {
    await db.query(
      `UPDATE "Order" SET "expiresAt" = now() + make_interval(secs => $2) WHERE id = $1`,
      [orderId, seconds],
    );
  } finally {
    await db.end();
  }
}

/** Confirmation emails Mailpit received for this order (matched by its stable Message-ID). */
export async function confirmationEmails(orderId: string) {
  const res = await fetch(`${E2E.mailpitUrl}/api/v1/messages?limit=200`);
  const body = (await res.json()) as {
    messages: Array<{ MessageID: string; Subject: string; To: Array<{ Address: string }> }>;
  };
  return body.messages.filter((m) => m.MessageID.includes(`order-${orderId}.confirmation`));
}
