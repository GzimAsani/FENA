# Fena: Orders module

[![CI](https://github.com/GzimAsani/FENA/actions/workflows/ci.yml/badge.svg?branch=development)](https://github.com/GzimAsani/FENA/actions/workflows/ci.yml)

An orders module for an online shop selling to the UK and Ireland: customers place orders in their own currency with the right VAT and their coupons, pay through a (simulated) payment provider within 10 minutes, receive a confirmation email, and can ask for a refund.

**Stack:** TypeScript everywhere. Fastify, PostgreSQL and Prisma for the API; BullMQ and Redis for background jobs; React, Mantine and TanStack Query for the shop; Vitest for tests; GitHub Actions for CI.

**Read next:** [business assumptions](docs/ASSUMPTIONS.md) (every rule the brief left open, and the choice made) · [how I worked with AI](docs/AI_LOG.md) · [working plan](docs/PLAN.md).

## Run it

You need **Node.js 22** (see `.nvmrc`) and **Docker**.

```bash
npm ci
cp .env.example server/.env
npm run infra:up            # PostgreSQL, Redis and Mailpit in Docker
npm run db:migrate          # create the tables
npm run db:seed             # 10 products, 5 customers with coupons
```

Then start three processes, each in its own terminal:

```bash
npm run dev:api             # HTTP API
npm run dev:worker          # background jobs: payments, emails, expiry
npm run dev:web             # the shop
```

| Open                                                              | What                                         |
| ----------------------------------------------------------------- | -------------------------------------------- |
| [localhost:5180](http://localhost:5180)                           | The shop                                     |
| [localhost:8025](http://localhost:8025)                           | Mailpit: the demo inbox for customer emails  |
| [localhost:3000/docs](http://localhost:3000/docs)                 | API reference (OpenAPI, generated from code) |
| [localhost:3000/admin/queues](http://localhost:3000/admin/queues) | Background jobs (Bull Board)                 |

**Tip for a demo:** set `ORDER_PAYMENT_TTL_SECONDS=60` in `server/.env` (and restart the API and worker) to watch an order expire after one minute instead of ten.

## A 3-minute tour

The start screen offers the five seed customers. Each one shows a different rule:

| Customer         | Shows                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| **Alice Morgan** | UK, pays in GBP, 20% VAT. `WELCOME10` (whole order), `FURNITURE20` (furniture only), one expired coupon |
| **Seán Murphy**  | Ireland, pays in EUR, 23% VAT                                                                           |
| **Conor Byrne**  | Lives in Ireland but pays in GBP: currency and VAT are independent                                      |
| **Priya Shah**   | Lives in the UK but pays in EUR; some products are not sold in EUR                                      |
| **Tom Clarke**   | `LOYAL50`: 50% off the whole order                                                                      |

1. **Shop as Alice.** Prices include the VAT of her delivery country (compare with Seán: same mug, 23% Irish VAT). Add the Oak Dining Table and Wireless Headphones, choose `FURNITURE20`: only the table is discounted. The cart is priced by the server, the same code that prices the order.
2. **Backorders.** Add 4 Standing Desks (2 in stock): the cart says 2 will ship later. Add the Walnut Bookshelf: the + button stops at the last one.
3. **Place the order.** Stock and the coupon are reserved for 10 minutes; the order page counts down.
4. **Pay with "Card declined"**, then with **"Card approved"**. The mock provider answers after about 1.5 seconds with a signed webhook; the page updates on its own.
5. **Open Mailpit**: the confirmation email arrives. `.env.example` sets `EMAIL_FAILURE_RATE=0.3`, so about one send in three fails first; the timeline shows the retries.
6. **Request a refund.** The order becomes `refunded` when the provider confirms. The coupon is not given back; backordered units are cancelled.
7. **Place another order and don't pay.** It expires: stock and coupon go back to the shop, and the customer's abandoned-orders counter goes up.

Every step is recorded in the order's timeline ("What happened").

## Architecture

```mermaid
flowchart LR
  Browser["Shop<br/>(React)"] -- "HTTP" --> API["API<br/>(Fastify)"]
  API -- "data + outbox row<br/>in one transaction" --> DB[("PostgreSQL<br/>source of truth")]
  Worker["Worker"] -- "outbox relay" --> DB
  Worker <-->|jobs| Redis[("Redis<br/>BullMQ queues")]
  Worker -- "mock payment provider:<br/>signed webhook" --> API
  Worker -- "SMTP" --> Mail["Mailpit"]
```

Two processes run the same codebase:

- **API**: answers HTTP requests. Whenever a request needs follow-up work (charge the card, send the email, refund), it writes that work as an **outbox** row in the same database transaction as the business change. Either both are saved or neither is.
- **Worker**: moves outbox rows into BullMQ queues and runs the jobs: the mock payment provider, the confirmation email, and the expiry sweep that cancels unpaid orders.

**Paying, step by step**

```mermaid
sequenceDiagram
  participant S as Shop
  participant A as API
  participant D as PostgreSQL
  participant W as Worker (mock provider)
  S->>A: POST /orders/:id/payments (Idempotency-Key)
  A->>D: attempt "processing" + outbox "payment.requested"
  A-->>S: 202, the page starts polling
  W->>D: relay picks up the outbox row
  W->>A: POST /webhooks/payment-provider (HMAC-signed)
  A->>D: verify signature, record event id once, order "paid",<br/>coupon used, email to send + outbox "order.paid"
  W->>D: relay → email job → SMTP, with retries
  S->>A: GET /orders/:id shows "paid" and the email status
```

## What makes it safe

| Risk                                        | Protection                                                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Two customers buy the last item             | One atomic `UPDATE … WHERE inStock >= quantity`: exactly one wins. Same pattern for coupons.                                                 |
| A double click or a retried request         | `Idempotency-Key` on create order, pay and refund: a retry returns the first response; the same key with a different body is refused.        |
| Paid twice, or paid and expired at once     | Row lock when a payment starts; conditional `pending → paid` / `pending → expired`: whichever commits first wins.                            |
| A fake or replayed "payment succeeded"      | HMAC-SHA256 signature over the raw body and a timestamp (5-minute window); each event id is processed once (inbox table).                    |
| A crash between "save" and "send the email" | Transactional outbox; job id = outbox id, so the email is queued once even if the relay crashes and retries.                                 |
| Email provider down                         | 8 attempts with exponential backoff (about 10 minutes). The order stays paid; a final failure is marked for follow-up.                       |
| A payment that arrives after the deadline   | Counted if the order was still waiting; refunded automatically if the expiry job cancelled it first ([assumption #20](docs/ASSUMPTIONS.md)). |
| Rounding errors                             | Money in integer minor units (pence, cents); discount and VAT rounded half-up per unit, so n items cost exactly n × the shown price.         |

Each protection has a test, and each of those tests was checked by removing the protection on purpose and watching it fail ([AI log, entry 6](docs/AI_LOG.md#6-proving-the-tests-can-fail-mutation-checks)).

## Tests

```bash
npm test            # needs `npm run infra:up`; uses its own *_test database
```

- **Server: 136 tests** against real PostgreSQL, Redis and Mailpit: pricing and VAT, concurrent orders for the last item, coupon races, idempotency, payment and expiry races, webhook signatures and duplicates, email retries, refunds, and end-to-end runs through the worker (including a real email over SMTP).
- **Web: 17 tests** for the cart rules and the order page states.
- **CI** runs formatting, lint, type checks, the web build and all tests on every pull request ([workflow](.github/workflows/ci.yml)).

## Project layout

```
server/    API and worker (src/api.ts, src/worker.ts), Prisma schema, seed data, tests
web/       the shop (Vite + React)
shared/    the API contract: zod schemas used by the server (validation, OpenAPI) and the web (types)
docs/      assumptions, plan, AI log
```

## Not in scope, and what I would do next

- **Authentication.** The email identifies the customer, as the brief allows ([assumption #1](docs/ASSUMPTIONS.md)). Production: the customer comes from the shop's login session; Bull Board goes behind admin auth.
- **A real payment provider.** The mock follows the same shape as Stripe or Adyen (asynchronous result, signed webhook, retries), so swapping it changes one module.
- **Housekeeping jobs.** Delete old idempotency keys and processed webhook ids; reconcile payment attempts stuck in `processing` by asking the provider.
- **More order actions.** Cancel an unpaid order immediately, and refund only the backordered units of a paid order.
- **Dependency audit.** `npm audit` reports a ReDoS advisory in `effect`, used only by the Prisma command-line tool (migrations, client generation), not at runtime. Prisma pins that exact version, so it is fixed by a Prisma update, not an override.

More in [docs/PLAN.md](docs/PLAN.md#open-items).
