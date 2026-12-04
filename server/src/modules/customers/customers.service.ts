import { notFound, unprocessable } from '../../lib/errors.js';
import type { DbClient } from '../../db.js';

/** Emails are stored lower-cased (see seed), and the API lower-cases input, so this is case-insensitive. */
export function findCustomerByEmail(db: DbClient, email: string) {
  return db.customer.findUnique({ where: { email }, include: { discountCoupons: true } });
}

const message = 'No customer is registered with this email address';

/** For GET-like lookups: the customer is the resource being asked for → 404. */
export async function getCustomerByEmailOr404(db: DbClient, email: string) {
  const customer = await findCustomerByEmail(db, email);
  if (!customer) throw notFound('CUSTOMER_NOT_FOUND', message);
  return customer;
}

/** For quotes and orders: the request is valid but references an unknown customer → 422. */
export async function getCustomerForOrder(db: DbClient, email: string) {
  const customer = await findCustomerByEmail(db, email);
  if (!customer) throw unprocessable('CUSTOMER_NOT_FOUND', message);
  return customer;
}
