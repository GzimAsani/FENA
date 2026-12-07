# Working plan (internal)

Deadline: Fri 11 Dec 2026. Target: submit Thu 10 Dec.

## Stack

| Layer      | Choice                                                              |
| ---------- | ------------------------------------------------------------------- |
| API        | Fastify + zod (type provider) + @fastify/swagger                    |
| DB         | PostgreSQL 17 + Prisma (raw SQL only for the outbox relay)          |
| Jobs       | BullMQ + Redis, transactional outbox in Postgres, Bull Board        |
| Frontend   | Vite + React + TypeScript + TanStack Query + React Router + Mantine |
| Email      | nodemailer → Mailpit (local inbox UI)                               |
| Tests      | Vitest, `app.inject()`, real Postgres + Redis + Mailpit             |
| Local / CI | docker compose / GitHub Actions service containers (same images)    |

## Repository layout (npm workspaces)

```
server/   Fastify API + worker (two entrypoints, shared modules), Prisma schema + seed
web/      Vite React app
shared/   zod schemas / types for the API contract (used by server and web)
docs/     assumptions, architecture, decisions, AI log
```

## Processes

- **api**: stateless HTTP, scales horizontally. Writes business data and outbox rows in one transaction.
- **worker**: relay (outbox → BullMQ), email sender, expiry sweeper (BullMQ job scheduler), refund processor, mock payment provider.
- **postgres**: source of truth. **redis**: BullMQ queues only (no business data).

## API sketch

| Method | Path                       | Notes                                                                                 |
| ------ | -------------------------- | ------------------------------------------------------------------------------------- |
| POST   | /customers/identify        | `{email}` → name, currency, country, VAT rate, usable coupons                         |
| GET    | /products?currency=        | catalogue with price for that currency (or unavailable)                               |
| POST   | /orders/quote              | price a cart (no side effects), the only place pricing runs = same function as create |
| POST   | /orders                    | `Idempotency-Key` required. Reserves stock + coupon, sets `expiresAt`                 |
| GET    | /orders?email=             | customer's orders                                                                     |
| GET    | /orders/:id                | details, statuses, payment attempts, notifications, timeline                          |
| POST   | /orders/:id/payments       | `Idempotency-Key`. `{simulate: "success" \| "failure"}` → attempt `processing`        |
| POST   | /webhooks/payment-provider | HMAC-signed by mock provider, dedup by eventId                                        |
| POST   | /orders/:id/refund         | `Idempotency-Key`. paid → refund_pending                                              |
| GET    | /health, /ready            | liveness / readiness                                                                  |
| GET    | /docs, /admin/queues       | Swagger UI, Bull Board                                                                |

## Key flows

- **Create order** (one tx): find customer → price lines → conditional stock decrement per line (sorted by productId to avoid deadlocks) → conditional coupon reserve → insert order + lines → store idempotency response.
- **Pay**: lock order row, refuse if not pending / past deadline / attempt in progress → create PaymentAttempt(processing) + outbox `payment.requested` → job `provider-charge` → mock provider waits ~1.5 s → sends signed webhook (same event id on every retry) → API verifies signature + timestamp before body validation, dedups on eventId (inbox row in the same tx) → conditional `pending → paid`, coupon used, completedOrders++, outbox `order.paid`. If the sweeper expired the order first → Refund(`late_payment_after_expiry`) + outbox `refund.requested` → job `provider-refund` → webhook `refund.succeeded`.
- **Expiry** (scheduler every 30 s): batch conditional `pending → expired`, release stock + coupon, abandonedOrders++, timeline event.
- **Outbox relay**: `SELECT … FOR UPDATE SKIP LOCKED LIMIT n` → `queue.add(..., { jobId: event.id })` → mark published. Duplicate relays are absorbed by the jobId.
- **Email**: Notification(pending) created in the payment transaction → job `send-order-confirmation` → render from the order snapshot → SMTP (Mailpit) with a stable Message-ID → `sent` + timeline event. Retries with exponential backoff (8 attempts ≈ 10 min), then `failed` + timeline event; the order stays paid. `EMAIL_FAILURE_RATE` env var to demo retries.
- **Refund**: `Idempotency-Key` → tx: conditional `paid → refund_pending` (a second request updates 0 rows → 409) + Refund(`customer_request`, full amount) + outbox `refund.requested` → job `provider-refund` → signed webhook `refund.succeeded` → `refunded`, backordered units released (never above zero stock; ASSUMPTIONS #9). `Refund.orderId` is unique: a database-level backstop against a second refund.

## Tests that matter most

1. Pricing unit tests: GB vs IE VAT, currency mismatch, category vs whole-order coupon, rounding, missing price.
2. Two concurrent orders for the last item → exactly one succeeds.
3. The same coupon in two concurrent orders → exactly one succeeds.
4. Payment vs expiry race → never both; late success → auto refund.
5. Idempotency: same key returns the same response, same key with a different body → 422.
6. Webhook: bad signature → 401, replayed event → processed once.
7. Email provider failing → order stays paid, retries, eventually sent.
8. Outbox relay crash between enqueue and mark → email sent once.

## Schedule (~30 h)

| Day    | Work                                                                                               | Status                                             |
| ------ | -------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Thu 3  | Docs (assumptions, plan, AI log), scaffold, docker compose, Prisma schema, seed with edge cases    | ✅                                                 |
| Fri 4  | Pricing engine + unit tests, identify/products/quote, create order with reservations + idempotency | ✅                                                 |
| Sat 5  | Day off                                                                                            |                                                    |
| Sun 6  | Payments + mock provider + signed webhooks, outbox relay, email worker, expiry scheduler           | ✅ outbox, expiry; payments done Mon 7; email next |
| Mon 7  | Payments (moved from Sun), email worker, refunds, GitHub Actions                                   | ✅ payments, email, refunds, CI, frontend core     |
| Tue 8  | Frontend: identify, catalogue, cart/checkout, order list, order detail with timeline               |                                                    |
| Wed 9  | Responsive polish, demo mode, README, architecture diagram, decisions, production readiness        |                                                    |
| Thu 10 | Buffer: finish what is left, fresh-clone run-through, final review, submit                         |                                                    |

## Open items

- Bull Board (`/admin/queues`) has no authentication. Production: admin auth or internal network only.
- BullMQ 6 can also use PostgreSQL as its queue backend. We use Redis (decided); worth mentioning as an option.

- `@prisma/adapter-pg` triggers a `pg` deprecation warning (concurrent `client.query()` inside a transaction). It is harmless on pg 8. Keep `pg` on 8.x until Prisma updates the adapter.
- Idempotency keys are never deleted yet: add a daily cleanup job (keys older than 24 h) with the worker.

- Payment attempts stuck in `processing` (provider never answers) block new attempts until the order expires. Production: a reconciliation job that asks the provider.
- Late confirmations (ASSUMPTIONS #20, option B chosen): if the sweeper cancels an order while its payment is processing, a payment started in time is refunded. Production improvement (option C): the sweeper skips orders with a processing attempt for a short grace period (e.g. 2 minutes past the deadline), so a customer who paid in time always gets the order.
- Webhook inbox (`ProcessedWebhookEvent`) rows are never deleted: same cleanup job as idempotency keys (keep ≥ the provider's retry window).
- Cancelling an unpaid order: today the customer simply does not pay and it expires after 10 minutes. Production: a "Cancel" button that runs the expiry code at once, so stock and the coupon are released immediately.
- Cancelling only the backordered units of a paid order ("keep the 2 desks I got, cancel the 2 still owed"): needs partial refunds per line (ASSUMPTIONS #23 allows full refunds only).

- Frontend: the catalogue shows prices excluding VAT, because VAT depends on the delivery country and is priced by the server at checkout. UK and Irish shops usually show prices including VAT; the API could return a VAT-inclusive display price per customer.
- Frontend bundle is one ~200 kB (gzip) file. Polish: load pages lazily so the shop does not wait for the order pages.

- Seed data: asked the recruiter. Until it arrives, use our own edge-case seed.
