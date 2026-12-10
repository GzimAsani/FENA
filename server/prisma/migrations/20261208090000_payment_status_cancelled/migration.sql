-- A customer can cancel an order before paying (POST /orders/:id/cancel).
ALTER TYPE "PaymentStatus" ADD VALUE 'cancelled' AFTER 'expired';
ALTER TABLE "Order" ADD COLUMN "cancelledAt" TIMESTAMP(3);
