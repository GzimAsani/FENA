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

export async function chooseCoupon(page: Page, code: string) {
  await page.getByLabel('Coupon').first().click();
  await page.getByRole('option', { name: new RegExp(`^${code}`) }).click();
}

export const cart = (page: Page) => page.locator('.mantine-Paper-root', { hasText: 'Your cart' });

/** Places the order once the server's quote is up to date; returns the new order's id. */
export async function placeOrder(page: Page): Promise<string> {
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
 * Moves an order's payment deadline into the past, instead of waiting 10 minutes. Everything after
 * that (the expiry job, releasing stock and coupon, the page update) runs for real.
 */
export async function moveDeadlineToPast(orderId: string) {
  const db = new pg.Client({ connectionString: E2E.databaseUrl });
  await db.connect();
  try {
    await db.query(`UPDATE "Order" SET "expiresAt" = now() - interval '1 second' WHERE id = $1`, [
      orderId,
    ]);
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
