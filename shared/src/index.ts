// API contract shared by server and web: enums and request/response schemas.
import { z } from 'zod';

export const Currency = z.enum(['GBP', 'EUR']);
export type Currency = z.infer<typeof Currency>;

export const Country = z.enum(['GB', 'IE']);
export type Country = z.infer<typeof Country>;

export const ProductCategory = z.enum(['furniture', 'electronics']);
export type ProductCategory = z.infer<typeof ProductCategory>;

export const PaymentStatus = z.enum(['pending', 'paid', 'expired', 'refund_pending', 'refunded']);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

export const OrderStatus = z.enum(['awaiting_payment', 'confirmed', 'cancelled', 'refunded']);
export type OrderStatus = z.infer<typeof OrderStatus>;
