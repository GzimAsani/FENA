# Fena: Orders module

[![CI](https://github.com/GzimAsani/FENA/actions/workflows/ci.yml/badge.svg?branch=development)](https://github.com/GzimAsani/FENA/actions/workflows/ci.yml)

An orders module for an online shop selling to the UK and Ireland: customers place orders in their own currency with the right VAT and their coupons, pay through a (simulated) payment provider within 10 minutes, receive a confirmation email, and can ask for a refund.

**Stack:** TypeScript everywhere. Fastify, PostgreSQL and Prisma for the API; BullMQ and Redis for background jobs; React, Mantine and TanStack Query for the shop; Vitest for tests; GitHub Actions for CI.

<table>
  <tr>
    <td width="42%"><img src="docs/images/shop.jpg" alt="The shop: prices including the customer's VAT, and a cart priced by the server with a furniture coupon and a backordered desk"></td>
    <td width="42%"><img src="docs/images/order.jpg" alt="An order paid after a declined card, with the confirmation email sent and every step on the timeline"></td>
    <td width="16%"><img src="docs/images/phone.jpg" alt="The cart on a phone"></td>
  </tr>
  <tr>
    <td>Prices with the customer's VAT; the cart is priced by the server (furniture coupon, backordered desk).</td>
    <td>Declined, then paid; confirmation email sent; every step on the timeline.</td>
    <td>The cart on a phone.</td>
  </tr>
</table>

Screenshots of the real app, regenerated with `npm run screenshots`.

| Deliverable                         | Where                                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Setup instructions                  | [Run it](#run-it)                                                                                                    |
| Architecture diagram                | [Architecture](#architecture): production design, and what is implemented, simulated or still needed                 |
| Technical decisions and assumptions | [Key decisions](#key-decisions), [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md), [Known limitations](#known-limitations) |
| Automated tests                     | [Tests](#tests)                                                                                                      |
| Production readiness                | [Production readiness](#production-readiness)                                                                        |
| AI-assisted development             | [AI-assisted development](#ai-assisted-development), [docs/AI_LOG.md](docs/AI_LOG.md)                                |

## Run it

You need **Node.js 22** (see `.nvmrc`) and **Docker**.

```bash
npm ci
npm run setup     # server/.env, PostgreSQL + Redis + Mailpit in Docker, migrations, seed data
npm run dev       # API, worker and shop together, in one terminal
```

`npm run setup` is safe to run again: it keeps an existing `server/.env`, never resets the database, and seeds only an empty one (`npm run db:reset` starts fresh). Prefer separate terminals? `npm run dev:api`, `npm run dev:worker` and `npm run dev:web` start the three processes one by one.

| Open                                                              | What                                         |
| ----------------------------------------------------------------- | -------------------------------------------- |
| [localhost:5180](http://localhost:5180)                           | The shop                                     |
| [localhost:8025](http://localhost:8025)                           | Mailpit: the demo inbox for customer emails  |
| [localhost:3000/docs](http://localhost:3000/docs)                 | API reference (OpenAPI, generated from code) |
| [localhost:3000/admin/queues](http://localhost:3000/admin/queues) | Background jobs (Bull Board)                 |

**Seed data.** The brief's initial data was not provided, so, with the recruiter's agreement, the seed is my own: [server/prisma/seed-data/](server/prisma/seed-data/) uses the brief's customer and product structures unchanged, with edge cases on purpose (last item in stock, backorders, products sold in one currency only, uncategorised products, expired coupons, an Irish customer paying in GBP, a price that exercises VAT rounding).

**Tip for a demo:** set `ORDER_PAYMENT_TTL_SECONDS=60` in `server/.env` (and restart `npm run dev`) to watch an order expire after one minute instead of ten.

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
7. **Place another order and don't pay.** It expires: stock and coupon go back to the shop, and the customer's abandoned-orders counter goes up. Or press **Cancel order** to release them at once.

Every step is recorded in the order's timeline ("What happened").

## Architecture

### Proposed production architecture

```mermaid
flowchart TB
  Browser["Customer browser<br/>React app"]
  CDN["CDN<br/>static web app"]
  LB["Load balancer<br/>TLS"]
  API["API × N<br/>stateless HTTP"]
  Worker["Worker × N<br/>queues and schedules"]
  DB[("PostgreSQL<br/>managed, standby, backups")]
  Redis[("Redis<br/>BullMQ queues")]
  PSP["Payment provider"]
  ESP["Email service"]
  Obs["Logs, metrics, alerts"]

  Browser --> CDN
  Browser -->|"API calls"| LB
  PSP -->|"signed webhooks"| LB
  LB --> API
  API -->|"data + outbox row,<br/>one transaction"| DB
  Worker -->|"outbox relay, expiry"| DB
  Worker <-->|"jobs"| Redis
  Worker -->|"charge, refund"| PSP
  Worker -->|"confirmation email"| ESP
  API -.-> Obs
  Worker -.-> Obs
```

| Component            | Responsibility                                                                                                                                                                                      | Scales by                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Web app**          | Shop UI. Static files; talks only to the API. Never calculates prices.                                                                                                                              | CDN                                              |
| **API**              | Validates requests, applies the business rules in database transactions, writes follow-up work as an **outbox** row in the same transaction, receives provider webhooks. Keeps no state of its own. | More instances behind the load balancer          |
| **Worker**           | Everything that must not wait for, or depend on, a request: relays outbox rows to queues, calls the payment provider, sends emails, expires unpaid orders on a schedule.                            | More instances; queues can get dedicated workers |
| **PostgreSQL**       | Source of truth: orders, stock, coupons, payments, outbox, idempotency keys, processed webhook ids.                                                                                                 | Bigger instance, read replicas for order history |
| **Redis (BullMQ)**   | Job queues with retries, backoff and schedules. Holds jobs only, no business data; persisted to disk (AOF).                                                                                         | Managed Redis with persistence                   |
| **Payment provider** | Charges and refunds; reports results asynchronously by signed webhook.                                                                                                                              | External                                         |
| **Email service**    | Delivers the confirmation email.                                                                                                                                                                    | External                                         |

**Paying, step by step** (the same data flow locally and in production):

```mermaid
sequenceDiagram
  participant S as Shop
  participant A as API
  participant D as PostgreSQL
  participant W as Worker
  participant P as Payment provider
  S->>A: POST /orders/:id/payments (Idempotency-Key)
  A->>D: attempt "processing" + outbox "payment.requested"
  A-->>S: 202, the page starts polling
  W->>D: relay picks up the outbox row and queues a job
  W->>P: charge
  P->>A: POST /webhooks/payment-provider (HMAC-signed)
  A->>D: verify signature, record event id once, order "paid",<br/>coupon used, email to send + outbox "order.paid"
  W->>D: relay → email job → email service, with retries
  S->>A: GET /orders/:id shows "paid" and the email status
```

### Implemented, simulated, and needed for production

| Part                 | Locally                                                                                                     | Before production                                                                                                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API and worker       | **Implemented**: two entry points of one codebase (`src/api.ts`, `src/worker.ts`)                           | Container images; several instances of each                                                                                                                                                                                                                                                       |
| Queues and schedules | **Implemented**: BullMQ on Redis, transactional outbox, expiry as a job schedule                            | Managed Redis with persistence                                                                                                                                                                                                                                                                    |
| Database             | **Implemented**: PostgreSQL in Docker, Prisma migrations                                                    | Managed PostgreSQL with standby, backups, connection pooling                                                                                                                                                                                                                                      |
| Payment provider     | **Simulated** inside the worker: answers after ~1.5 s with an HMAC-signed webhook, same event id on retries | Real provider API, called with the payment attempt id as its **idempotency key** (a timed-out charge request must never charge twice); hosted card entry with 3-D Secure, so card data never touches our servers; reconciliation against the provider's status API (implemented against the mock) |
| Refunds              | **Simulated** by the same mock provider; always succeed                                                     | Provider refund API with the refund id as idempotency key; handling of failed refunds                                                                                                                                                                                                             |
| Email                | **Simulated**: real SMTP into Mailpit, with an optional failure rate to show retries                        | Transactional email API with an idempotency key (SMTP can't prevent a duplicate after a crash); SPF/DKIM/DMARC; bounce handling                                                                                                                                                                   |
| Customer identity    | **Simulated**: the customer types their email (authentication is out of scope)                              | The shop's existing login session                                                                                                                                                                                                                                                                 |
| Operations           | **Implemented**: JSON logs, `/health` and `/ready`, Bull Board, CI                                          | Log aggregation, metrics and alerts, Bull Board behind admin auth, deployment pipeline                                                                                                                                                                                                            |

The mock provider is real HTTP with real signatures, so it proves everything on **our side of the webhook**: forged and old events rejected, duplicates applied once, results delivered late when the API was down, exact amounts enforced. It cannot prove the other direction, **our call to the provider**, which in the mock is a step inside our own worker.

### Designed for the production concerns in the brief

| Concern                         | How the design handles it                                                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Several instances               | The API keeps no state; all coordination is in PostgreSQL (conditional updates, row locks, unique constraints). Several relays share the outbox with `FOR UPDATE SKIP LOCKED`; expiry is one BullMQ schedule, not a timer per process.                                               |
| Different workloads             | Request handling (API) and slow external work (worker) are separate processes, scaled separately. Separate queues: payments (concurrency 10), emails (5), maintenance (1).                                                                                                           |
| Work independent of requests    | Expiry, emails and provider calls run in the worker. Orders expire with no browser open.                                                                                                                                                                                             |
| Many customers at once          | Stock and coupons change in one atomic conditional update each, so the last item is sold once. `Idempotency-Key` makes retries and double clicks safe.                                                                                                                               |
| Restarts and temporary failures | Follow-up work is saved with the business change (outbox), so a crash or a Redis outage loses nothing. Jobs retry with backoff; webhooks are processed once per event id; both processes shut down cleanly on `SIGTERM`; results that never arrive are reconciled with the provider. |
| Growth                          | Add API or worker instances independently; give busy queues their own workers; add read replicas for order history.                                                                                                                                                                  |

## Key decisions

| Decision                                           | Why                                                                                                                                       | Trade-off                                                                                                                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One API contract in `shared/`** (zod)            | One schema validates requests on the server, types the web app and generates the OpenAPI docs: they cannot disagree.                      | Both sides deploy from the same repository                                                                                                                                                         |
| **Fastify**                                        | Schema validation and OpenAPI built in (zod type provider), plugin encapsulation, fast.                                                   | Smaller ecosystem than Express                                                                                                                                                                     |
| **PostgreSQL**                                     | Money and stock need transactions, row locks, unique constraints and `SKIP LOCKED`.                                                       |                                                                                                                                                                                                    |
| **Prisma**                                         | Readable schema and migrations, type-safe queries. Raw SQL only for row locks (`FOR UPDATE`, `SKIP LOCKED`), which Prisma has no API for. | Less control over SQL                                                                                                                                                                              |
| **BullMQ + Redis** for jobs                        | Retries, backoff, schedules and a dashboard out of the box; widely used.                                                                  | A second datastore, so a **transactional outbox** keeps database and queue consistent (pg-boss was considered: [AI log 2](docs/AI_LOG.md#2-choosing-the-stack-steering-correcting-and-overruling)) |
| **Asynchronous payments with signed webhooks**     | Real providers work this way; it lets the design show idempotency, duplicate events and late results.                                     | The UI polls for the result                                                                                                                                                                        |
| **Money in integer minor units, rounded per unit** | No floating point near money; n items always cost exactly n × the shown price ([assumption #11](docs/ASSUMPTIONS.md)).                    |                                                                                                                                                                                                    |
| **React, Vite, Mantine, TanStack Query**           | Responsive components out of the box; server state with caching and polling instead of hand-written loading logic.                        |                                                                                                                                                                                                    |
| **Tests against real services**                    | Locks, races and queues cannot be tested meaningfully against mocks.                                                                      | Tests need Docker                                                                                                                                                                                  |

Every business rule the brief left open (coupons, stock reservation, expiry, late payments, refunds, VAT rounding) is listed with its reason in [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md).

**What makes it safe**

| Risk                                          | Protection                                                                                                                                                                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two customers buy the last item               | One atomic `UPDATE … WHERE inStock >= quantity`: exactly one wins. Same pattern for coupons.                                                                                                                                      |
| A double click or a retried request           | `Idempotency-Key` on create order, pay and refund: a retry returns the first response; the same key with a different body is refused.                                                                                             |
| Paid twice, or paid and expired at once       | Row lock when a payment starts; conditional `pending → paid` / `pending → expired`: whichever commits first wins.                                                                                                                 |
| Cancel, pay and expiry at the same moment     | Cancel locks the order row like "Pay", and is refused while a payment is in progress; expiry is conditional on `pending`. One of them wins; stock and coupon are released once.                                                   |
| A fake, replayed or wrong "payment succeeded" | HMAC-SHA256 signature over the raw body and a timestamp (5-minute window); each event id is processed once (inbox table); the amount and currency must match what was charged or refunded.                                        |
| A crash between "save" and "send the email"   | Transactional outbox; job id = outbox id, so the email is queued once even if the relay crashes and retries.                                                                                                                      |
| Email provider down                           | 8 attempts with exponential backoff (about 10 minutes). The order stays paid. After that the job stays in Bull Board's failed list for 7 days, and "Retry" there gives it one more try.                                           |
| A payment or refund result that never arrives | **Reconciliation:** every minute the worker asks the provider about results more than 2 minutes late, and applies the answer through the same once-only path as a webhook. A webhook that still arrives later changes nothing.    |
| Tables growing forever                        | A daily **retention** job deletes idempotency keys after 24 h, processed webhook ids after 30 days (beyond the provider's retry window) and published outbox rows after 7 days; rows that failed to publish are kept for a human. |
| A payment that arrives after the deadline     | Counted if the order was still waiting; refunded automatically if the expiry job cancelled it first ([assumption #20](docs/ASSUMPTIONS.md)).                                                                                      |
| Rounding errors                               | Money in integer minor units (pence, cents); discount and VAT rounded half-up per unit, so n items cost exactly n × the shown price.                                                                                              |

## Known limitations

- **No authentication or authorisation.** The email identifies the customer, as the brief allows ([assumption #1](docs/ASSUMPTIONS.md)). So every order endpoint trusts the caller: anyone can list a customer's orders by customer id (the seed ids are sequential, e.g. `cus_001`), and anyone who knows an order id can pay or **refund** it. This is [pre-production blocker #1](#blockers-before-any-real-customer-in-order), with its design. Bull Board is switched off in production by default (`QUEUE_DASHBOARD_ENABLED`).
- **Refunds are all or nothing.** Refunding only some items, or cancelling only the backordered units of a paid order, is not possible (partial refunds are out of scope in the brief).
- **The mock provider's refunds always succeed**; a failed refund is not handled.
- **Statuses update by polling, only while something can change:** every second while a payment, refund or email is in progress; for an unpaid order, at its deadline and at least once a minute (about 10 requests in 10 minutes); never once the order is final. So a payment made on another device can take up to a minute to show. The polled reads are logged only on warnings and errors. Push updates are designed in the [plan](docs/PLAN.md).
- **`npm audit`** reports a ReDoS advisory in `effect`, used only by the Prisma command-line tool (migrations, client generation), not at runtime. Prisma pins that exact version, so it is fixed by a Prisma update, not an override.

## Tests

```bash
npm test            # needs `npm run infra:up`; uses its own *_test database
npm run e2e         # browser tests; first time: npx -w e2e playwright install chromium firefox
```

The tests focus on where an orders system loses money or trust: prices, concurrency, retries and failures.

- **Unit** (no I/O): pricing and VAT for both countries, coupons, rounding; money arithmetic; webhook signatures; the confirmation email; the cart rules, order page states and email check in the web app (including that it never refuses an email the server accepts).
- **Integration** against real PostgreSQL and Redis: cancelling an unpaid order (also racing a payment and the expiry job), reconciliation of results that never arrived, retention; two customers buying the last item, the same coupon in two orders, idempotent retries, payment vs expiry races, duplicate and forged webhooks, late payments, email retries and final failure, refunds, backorders.
- **In a real browser** (Playwright): the README tour against the real API, worker, database, queues and Mailpit: identify, VAT-inclusive prices, a category coupon, a backorder, a declined then approved payment, exactly one confirmation email, a refund and the order history; an unpaid order expiring, and one cancelled, each releasing its stock and coupon; the same shop on a phone. It runs on its own database and ports, with production settings. The repeatable scenarios also run in **Firefox** and, in CI, in **Safari's engine on an iPhone profile** (it needs system libraries CI installs; locally opt in with `E2E_WEBKIT=1`).
- **End to end through the worker**: API → outbox → queue → mock provider → signed webhook over HTTP → paid; and a real email over SMTP into Mailpit.

**Server: 160 tests. Web: 27 tests. Browser: 5 scenarios, 11 runs across three browsers.** The important tests were mutation-checked: each protection was removed on purpose to confirm its test fails ([AI log 6](docs/AI_LOG.md#6-proving-the-tests-can-fail-mutation-checks)). **CI** runs formatting, lint, type checks, the web build, all tests and the browser tests on every pull request ([workflow](.github/workflows/ci.yml)).

## Production readiness

### Blockers before any real customer, in order

1. **Identity and ownership.** Today every order endpoint trusts the caller, because the brief puts authentication out of scope. The design: the customer comes from the shop's existing login session, never from a typed email; `GET /me/orders` replaces the customer id in the URL; one ownership check (`order.customerId === session.customerId`) guards every order endpoint (view, pay, cancel, refund) and answers 404 for someone else's order, so order ids cannot be probed; customer ids become opaque; identify, checkout and payment are rate limited.
2. **A real payment provider.** Charge and refund requests sent with our attempt or refund id as the provider's idempotency key; hosted card entry with 3-D Secure, so card data never touches our servers; its webhook secret in a secrets manager, rotated; refund failures handled; reconciliation switched from the mock to the provider's status API.
3. **Monitoring and alerts** on the failure paths that already exist: outbox rows waiting too long, jobs in the failed list, emails marked failed, every result the reconciliation job had to fetch (each one is a missing webhook), webhook rejections, API error rate and latency. Logs collected centrally.
4. **Managed data with backups.** Managed PostgreSQL with a standby, point-in-time backups and a tested restore; managed Redis with persistence and `noeviction`, so queued jobs are never dropped.

### Also before launch

- **Deployment.** Container images for the API and the worker; the web app as static files on a CDN. Database migrations (`prisma migrate deploy`) as a release step before new code starts, written to be backward compatible. Both processes already stop cleanly on `SIGTERM`, and `/ready` checks PostgreSQL and Redis for the load balancer. Connection pooling as instances grow.
- **Email.** A transactional email API with idempotency keys and bounce handling; SPF, DKIM and DMARC for the sending domain.
- **Security hygiene.** Secrets from a secrets manager, not files; Bull Board behind admin auth (it is off in production by default); dependency scanning in CI; retention periods for personal data reviewed with legal.
- **Testing.** A load test of checkout and the webhook endpoint; browser tests on more browsers and screen sizes.

## AI-assisted development

I used Claude Code throughout: to analyse the brief and list its open questions, compare technical options, and implement one reviewed feature branch at a time. Before submitting, I ran a structured review with it, one question at a time (requirements vs assumptions, failure modes, the smallest design, claims against evidence, invariants, risks, what the simulations prove); it found and fixed a missing currency check, an admin dashboard exposed in production and two untested invariants. I treated its output like a colleague's pull request: read it, questioned it, and verified it with tests, including tests checked by breaking the code on purpose.

[docs/AI_LOG.md](docs/AI_LOG.md) has the working rules I gave it, real prompts, and the cases where it was wrong and how that was caught (for example race tests that passed without racing, a refund rule that was only half right, and prices that could differ by a penny from what was charged).

## Project layout

```
server/    API and worker (src/api.ts, src/worker.ts), Prisma schema, seed data, tests
web/       the shop (Vite + React)
shared/    the API contract: zod schemas used by the server (validation, OpenAPI) and the web (types)
docs/      assumptions, AI log, working plan
```
