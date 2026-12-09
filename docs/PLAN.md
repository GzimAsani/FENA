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

| Method | Path                                 | Notes                                                                                 |
| ------ | ------------------------------------ | ------------------------------------------------------------------------------------- |
| POST   | /customers/identify                  | `{email}` → name, currency, country, VAT rate, usable coupons                         |
| GET    | /products?currency=&deliveryCountry= | catalogue with price for that currency (or unavailable), incl. VAT for the country    |
| POST   | /orders/quote                        | price a cart (no side effects), the only place pricing runs = same function as create |
| POST   | /orders                              | `Idempotency-Key` required. Reserves stock + coupon, sets `expiresAt`                 |
| GET    | /customers/:id/orders                | customer's orders, newest first (production: `/me/orders` from the session)           |
| GET    | /orders/:id                          | details, statuses, payment attempts, notifications, timeline                          |
| POST   | /orders/:id/payments                 | `Idempotency-Key`. `{simulate: "success" \| "failure"}` → attempt `processing`        |
| POST   | /webhooks/payment-provider           | HMAC-signed by mock provider, dedup by eventId                                        |
| POST   | /orders/:id/refund                   | `Idempotency-Key`. paid → refund_pending                                              |
| GET    | /health, /ready                      | liveness / readiness                                                                  |
| GET    | /docs, /admin/queues                 | Swagger UI, Bull Board (off by default in production)                                 |

## Key flows

- **Create order** (one tx): find customer → price lines → conditional stock decrement per line (sorted by productId to avoid deadlocks) → conditional coupon reserve → insert order + lines → store idempotency response.
- **Pay**: lock order row, refuse if not pending / past deadline / attempt in progress → create PaymentAttempt(processing) + outbox `payment.requested` → job `provider-charge` → mock provider waits ~1.5 s → sends signed webhook (same event id on every retry) → API verifies signature + timestamp before body validation, dedups on eventId (inbox row in the same tx) → conditional `pending → paid`, coupon used, completedOrders++, outbox `order.paid`. If the sweeper expired the order first → Refund(`late_payment_after_expiry`) + outbox `refund.requested` → job `provider-refund` → webhook `refund.succeeded`.
- **Expiry** (BullMQ job schedule, every 15 s): one transaction per overdue order: conditional `pending → expired`, release stock (backorders too) + coupon, abandonedOrders++, timeline event.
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

| Day    | Planned                                                                                            | Status                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Thu 3  | Docs (assumptions, plan, AI log), scaffold, docker compose, Prisma schema, seed with edge cases    | ✅                                                                                         |
| Fri 4  | Pricing engine + unit tests, identify/products/quote, create order with reservations + idempotency | ✅                                                                                         |
| Sat 5  | Day off                                                                                            |                                                                                            |
| Sun 6  | Payments + mock provider + signed webhooks, outbox relay, email worker, expiry scheduler           | ✅ outbox, expiry; payments moved to Mon 7                                                 |
| Mon 7  | Payments, email worker, refunds, GitHub Actions                                                    | ✅ all, plus the frontend and the docs planned for Tue–Wed, plus the pre-submission review |
| Tue 8  | Frontend: identify, catalogue, cart/checkout, order list, order detail with timeline               | ✅ done Mon 7                                                                              |
| Wed 9  | Responsive polish, README, architecture diagram, decisions, production readiness                   | ✅ done Mon 7; Tue 8: browser end-to-end tests, then operational recovery                  |
| Thu 10 | Buffer, release, submit                                                                            | Release checklist below                                                                    |

## Review before submission (Mon 7)

With the features complete, the work was reviewed one question at a time, each with a concrete outcome (details in [AI_LOG entry 11](AI_LOG.md#11-a-structured-review-before-submission)):

| Review                                                             | Outcome                                                                                                                                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every line of the brief against the repository                     | Three partly covered deliverables completed (production architecture, technology reasons, production readiness); an explicit rule without a test got one |
| Requirements vs assumptions                                        | Three implicit assumptions written down (ASSUMPTIONS #25–#27)                                                                                            |
| Failure modes per flow (retries, duplicates, concurrency, outages) | Every flow is safe to repeat; remaining gaps named (stuck attempts, at-least-once email)                                                                 |
| Smallest design vs ours                                            | Redis + outbox is the most debatable addition (see "Deferred decisions")                                                                                 |
| Claims checked against code, library source and tests              | Three imprecise statements corrected                                                                                                                     |
| Invariants and the tests that must catch their failure             | Two untested invariants covered; a missing currency check on refund confirmations fixed                                                                  |
| Risk review of all PRs                                             | Queue dashboard off by default in production; authorisation limits stated precisely; a polling bug fixed                                                 |
| Assumptions contradicted by implementation                         | Listing orders by customer id re-decided for production (`GET /me/orders`); PLAN and ASSUMPTIONS corrected                                               |
| What the simulations prove                                         | Production list extended: idempotency keys on outbound provider calls, 3-D Secure, refund failures                                                       |

## Improvements after the external review (Tue 8 – Wed 9)

An external review rated the submission 8.5/10 and named four improvements. Ahead of schedule, these are worked through in order, one PR each:

| #   | Improvement                                                                                                                                                                     | Why                                                                                                | Status                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1   | **Browser end-to-end tests in CI** (Playwright): the README tour, expiry, phone layout                                                                                          | Review point 2: no automated test across UI, API and polling                                       | ✅ PR #20 (also found and fixed a phone cart bug) |
| 2   | **Operational recovery:** a reconciliation job for payment attempts stuck in `processing`; retention jobs for idempotency keys, processed webhook ids and published outbox rows | Review point 3; Known limitations                                                                  | ✅ PR #21                                         |
| 3   | **Pre-production blockers** in the README, identity first, with the ownership-check design                                                                                      | Review point 1: treat identity as a hard blocker                                                   | ✅ PR #22                                         |
| 4   | **Cancel an unpaid order early:** reuses the expiry code, so stock and coupon are released at once                                                                              | Brief 7.5 ("perform available order-related actions"); ASSUMPTIONS #27                             | ✅ PR #22                                         |
| 5   | **Smaller frontend bundle:** measure, load pages lazily, split large libraries into cacheable files, keep zod out of the browser if it is large                                 | One 676 kB file; every build warns above 500 kB                                                    | ✅ PR #23                                         |
| 6   | **Run it in three commands:** `npm run setup` (safe to repeat) and `npm run dev` (API, worker and shop in one terminal)                                                         | Fewer steps for a reviewer between cloning and seeing the shop                                     | ✅ PR #24                                         |
| 7   | **Screenshots in the README** (generated from the real app) and **browser tests in Firefox and Safari's engine** (iPhone profile, in CI)                                        | Reviewers see the product at a glance; the brief asks for a consistent experience across devices   | ✅ PR #25 (also fixed the coupon list on phones)  |
| 8   | **Smarter order refresh:** an unpaid order page sleeps until its deadline (a minute at most) instead of asking every 5 seconds; the polled reads are logged only on warnings    | About 120 requests per unpaid order, each logged: wasteful for a shop with hundreds of customers   | ✅ PR #26                                         |
| 9   | **Outbox through a long Redis outage:** a Redis outage no longer counts towards an event's 20-attempt limit, and one failing event no longer holds back the events behind it    | Found while explaining a Redis outage: about 70 seconds without Redis set events aside for a human | ✅ This PR                                        |

Review point 4 (stale PLAN) was fixed in PR #19.

**Deliberately not done:**

- **Refund failures:** needs a product decision first (does the order return to "paid"? can the customer retry? who contacts them?). ASSUMPTIONS #23 states the production behaviour.
- **Authentication:** out of scope in the brief; an email-only login would add no real security. Documented as pre-production blocker #1 instead.
- **Push updates instead of polling:** polling now happens only while something can change (about 10 requests per unpaid order). Push would make results instant, at the cost of new moving parts. The design when the numbers justify it: after each status change, publish `order:{id} changed` on Redis; every API instance forwards it over Server-Sent Events to the pages watching that order, which then reload it; a slow poll stays as a backup, because Redis pub/sub can drop messages. WebSockets are not needed: only the server talks.
- **Overriding the `npm audit` finding:** the advisory is inside the Prisma CLI, which pins the version; forcing a newer one broke Prisma. Fixed by a Prisma update.

## Release checklist (Thu 10)

- [ ] Final branches merged into `development`; CI green.
- [ ] Release PR `development` → `main`; CI green on `main`.
- [ ] Fresh clone of `main`, following the README exactly: setup, tour, `npm test`.
- [ ] Repository visible to the reviewers (public, or reviewers invited); link checked in a private browser window.
- [ ] README diagrams render on GitHub; README, ASSUMPTIONS and AI_LOG read once end to end.
- [ ] Submit the link.

## Deferred decisions (with what would make me revisit them)

**Security**

- **Authentication and ownership checks** (out of scope in the brief). Every order endpoint trusts the caller today. Revisit: before any real customer uses it. Design: customer from the login session, `GET /me/orders`, ownership check on every order endpoint (ASSUMPTIONS #1).
- **Bull Board** is off by default in production (`QUEUE_DASHBOARD_ENABLED`). Revisit: when operators need it; then behind admin auth or on an internal network only.

**Operations**

- **Reconciliation and retention** are implemented (improvement 2). Revisit: switch reconciliation from the mock to the real provider's status API; review the retention periods with legal and finance.
- **Alerts:** outbox rows waiting too long or past 20 attempts, failed jobs, emails marked failed, webhook rejections.

**Product (PM)**

- **Late confirmations** (ASSUMPTIONS #20, option B). Option C: the sweeper skips orders with a processing attempt for a short grace period, so a customer who paid in time always gets the order.
- **Cancel only the backordered units** of a paid order (needs partial refunds) (ASSUMPTIONS #27). Cancelling a whole unpaid order is done (improvement 4).
- **Delivery costs** and **limits on unpaid orders holding stock** (ASSUMPTIONS #25, #26).

**Architecture**

- **Queue on PostgreSQL instead of Redis.** BullMQ was chosen for retries, schedules and its dashboard, at the cost of a second datastore and the outbox that keeps them consistent. A PostgreSQL-backed queue (pg-boss, or a table with `SKIP LOCKED`) would remove both. Not changed now: the current design works and is tested, including crash and Redis-outage cases. Revisit: in a design review before production.

**Technical debt**

- `@prisma/adapter-pg` triggers a harmless `pg` deprecation warning; keep `pg` on 8.x until Prisma updates the adapter.
- The frontend loads Mantine's full stylesheet (253 kB, 37 kB compressed); importing only the styles of the components we use would shrink it. The JavaScript was split and trimmed in improvement 5.
- `npm audit` reports an advisory in `effect`, used only by the Prisma CLI; fixed by a Prisma update.

**Decided**

- Seed data: our own, in the brief's structures with edge cases on purpose; the recruiter confirmed this is fine.
