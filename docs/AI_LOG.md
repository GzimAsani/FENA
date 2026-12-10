# AI-assisted development

**Tool:** Claude Code (Claude Opus) in VS Code, used throughout: requirements analysis, research, implementation, tests and review.
**Principle:** AI output is a proposal. I treat it like a junior colleague's pull request: I read the diff, ask for explanations until I could defend every line myself, and only then commit it.

## How I work with AI

**Three roles**

| Role                | What I use it for                                                                   | Example                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Researcher          | Find gaps in the requirements, compare options, read library sources                | [1](#1-requirements-analysis-before-any-code), [2](#2-choosing-the-stack-steering-correcting-and-overruling)     |
| Implementer         | Focused, reviewable changes, one feature branch at a time                           | [4](#4-concurrency-selling-the-last-item-exactly-once), [5](#5-outbox-relay-a-production-hang-found-by-a-test)   |
| Reviewer and tester | Failure scenarios, race tests, and proving tests can fail                           | [6](#6-proving-the-tests-can-fail-mutation-checks), [7](#7-payments-race-tests-that-passed-for-the-wrong-reason) |
| Auditor             | A structured review before submission: requirements, failure modes, evidence, risks | [11](#11-a-structured-review-before-submission)                                                                  |

**How I steered the build.** Real prompts from this project, edited only for typos and grammar:

| Practice                                 | My instruction                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan before building                     | _"Analyse it first and let's brainstorm. What is the plan?"_                                                                                                                                  |
| Challenge rules that aren't in the brief | _"Why don't we restock? Was that part of the requirements?"_ ([9](#9-refunds-and-backorders-an-ai-argument-that-was-only-half-right))                                                         |
| Decisions stay with me                   | _"What decision do I need to make, and what is your recommendation?"_                                                                                                                         |
| Fix it, don't just document it           | _"We should be careful with numbers. Can we fix it to show the same?"_ ([10](#10-prices-we-should-be-careful-with-numbers))                                                                   |
| Design for the real load                 | _"But isn't this bad design? … This is a demo of something very similar that they're building with a hundred users, and having a 5s log for every user or something just sounds bad, right?"_ |
| I review and make every commit           | _"Uncommit them so I can see the changes and your explanations. I will make the commits myself."_                                                                                             |
| I can defend every line                  | _"Explain what happened in this MR, including the code, so I can explain it if asked."_                                                                                                       |

**How I reviewed it before submission.** With the features complete, I reviewed the work one question at a time ([11](#11-a-structured-review-before-submission)). Each prompt is quoted as I wrote it, next to what it found:

| Review                       | My prompt                                                                                                                                                  | What it found                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Requirements vs assumptions  | _"Separate what the brief requires from what we're assuming. Flag unclear business rules before choosing an implementation."_                              | Three assumptions the code relied on but nobody had written down (ASSUMPTIONS #25–#27)                                    |
| Failure modes                | _"For each important flow, walk through retries, duplicate requests, concurrency, and component failures. Explain what happens to the data in each case."_ | Every flow is safe to repeat; the remaining gaps named (stuck payment attempts, at-least-once email)                      |
| Simplicity                   | _"Show me the smallest design that meets the requirements, plus the trade-offs of any added infrastructure or abstraction."_                               | Redis plus the outbox is the most debatable addition; a PostgreSQL queue would remove both                                |
| Evidence                     | _"Check behavior against the code, installed library version, or a test. Mark anything you can't verify as uncertain."_                                    | Three imprecise claims corrected against HMRC's VAT notice and BullMQ's source                                            |
| Invariants                   | _"For each important business rule, identify the invariant and the failure case the test should catch."_                                                   | Two untested invariants; a refund confirmation in the wrong currency was accepted. Both fixed and tested                  |
| Risk review                  | _"Review the past PRs' changes for correctness, data integrity, security, and operational risks. Rank findings by impact and cite the relevant code."_     | The unauthenticated job dashboard was mounted on production APIs; enumerable customer orders; a polling bug               |
| Decisions under new evidence | _"If implementation or testing contradicts an assumption, explain the conflict and propose an update to the decision."_                                    | Listing orders by customer id traded a small privacy risk for a bigger one; production design changed to `GET /me/orders` |
| Simulations                  | _"For simulated integrations, state what the simulation proves and what still needs to be built or operated in production."_                               | The mock cannot exercise our outbound call to the provider: idempotency keys on charge and refund requests are required   |

**Verification habits:** each change passes formatting, lint, type-check and the full test suite (real Postgres and Redis) before I review it. Library behaviour is checked against the _installed_ version, not the AI's memory. New race and failure tests get a **mutation check**: the protection is removed on purpose to confirm the test catches it ([6](#6-proving-the-tests-can-fail-mutation-checks)).

## Where the AI was wrong, and how it was caught

| AI mistake                                                                                                                                                                                   | How it was caught                                                                                                                      | Outcome                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Said Prisma was weak at atomic conditional updates                                                                                                                                           | The AI corrected its own claim in a follow-up comparison                                                                               | `updateMany` with a `where` condition is used for every state change                                                                                |
| Gave Prisma 6 migration steps for Prisma 7 (no automatic `prisma generate`)                                                                                                                  | I hit `Cannot read properties of undefined` while practising                                                                           | `npm run db:migrate` now runs `generate` too                                                                                                        |
| Amended a commit I had already pushed                                                                                                                                                        | The branch history tangled when I pulled                                                                                               | Rule: check whether a branch is pushed before rewriting history                                                                                     |
| Tried to undo a test change with `git checkout <file>`, which would have discarded other uncommitted work                                                                                    | Blocked by Claude Code's permission system                                                                                             | Changes are reverted by editing them back                                                                                                           |
| Assumed BullMQ fails fast when Redis is down                                                                                                                                                 | A test it wrote timed out                                                                                                              | 3-second limit per job add ([5](#5-outbox-relay-a-production-hang-found-by-a-test))                                                                 |
| Wrote payment race tests that passed without really racing                                                                                                                                   | Mutation checks, and counting which side won each race                                                                                 | Stronger and jittered race tests ([7](#7-payments-race-tests-that-passed-for-the-wrong-reason))                                                     |
| Argued backordered units “cannot have shipped”, so a refund may release them all                                                                                                             | I asked about a delivery arriving before the refund                                                                                    | Release capped at zero stock ([9](#9-refunds-and-backorders-an-ai-argument-that-was-only-half-right))                                               |
| Accepted (and documented) a penny difference between the shown price and the charged price                                                                                                   | I asked whether they could always agree                                                                                                | VAT and discounts rounded per unit ([10](#10-prices-we-should-be-careful-with-numbers))                                                             |
| Let the tests read business settings from the developer's `.env`                                                                                                                             | A fresh-clone run-through of the README: with its own demo tip (60-second payment window), 2 tests failed                              | Tests pin those settings; the run-through is now part of the release check                                                                          |
| Checked the amount but not the currency of a refund confirmation; the charge's amount check had no test                                                                                      | Listing each business rule as an invariant and the test that should catch its failure: deleting the amount check kept every test green | Tests for exact amount and currency on charges and refunds, mutation-checked; currency check added to refunds                                       |
| Mounted the queue dashboard (no login; can delete jobs) on every API, production included                                                                                                    | The risk review of all PRs                                                                                                             | Off by default in production, with a test                                                                                                           |
| Stated HMRC's VAT rounding rule and two BullMQ retry behaviours imprecisely                                                                                                                  | Checking each claim against HMRC's VAT Notice 700 and BullMQ's installed source                                                        | Wording corrected in ASSUMPTIONS, the README and this log                                                                                           |
| On phones, "View cart" scrolled to the cart before its price quote had loaded; the cart then grew and "Place order" could end up below the screen                                            | The new browser end-to-end test tapped it straight after adding an item; my earlier screenshot checks never did                        | On phones the cart opens in a drawer; the test checks "Place order" is fully on screen                                                              |
| Opened the coupon list in a page-level layer, which ends up behind the phone cart drawer: phone customers could not choose a coupon                                                          | The first CI run on Safari's engine (iPhone profile) failed; I reproduced it locally at iPhone size                                    | The list opens inside the cart; the expiry test now chooses a coupon on a phone                                                                     |
| Kept an unpaid order page asking for news every 5 seconds for 10 minutes, though the page already knows the deadline: about 120 requests per order, each written to the log                  | I questioned it for a shop with hundreds of customers                                                                                  | The page sleeps until the deadline (a minute at most): about 10 requests; a unit test counts them, and the polled reads are logged only on warnings |
| Counted a Redis outage against each outbox event's 20-attempt limit, so about 70 seconds without Redis set payments aside for a human; one failing event also held back the events behind it | Explaining a Redis outage to me during a walkthrough of the code; two tests then proved both                                           | Only failures while Redis answers count, and the relay carries on past a failing event ([5](#5-outbox-relay-a-production-hang-found-by-a-test))     |

## Selected interactions

### 1. Requirements analysis before any code

- **Task:** Understand the brief and plan the work.
- **I asked:** I pasted the assessment and the job description: _"Analyse it first and let's brainstorm. What is the plan? How long should it take?"_
- **AI proposed:** Business rules implied by the data structures:
  - `priceList` currencies are optional, so some products can't be sold in some currencies.
  - `orderCurrency` and `deliveryCountry` are independent, so a customer can pay in GBP with Irish VAT.
  - Coupons have `expired` but no `used` flag, so single use is undefined.
  - The order counters need to be maintained.

  It also mapped the job description's must-haves (idempotency, retries, signed webhooks) to features.

- **My evaluation:** Every rule was checked against the brief. The estimate became a day-by-day schedule ([PLAN.md](PLAN.md)), which I adjusted as the week went on.
- **Decision:** Ambiguities are documented as assumptions ([ASSUMPTIONS.md](ASSUMPTIONS.md)) rather than sent as questions. I emailed the recruiter only about the missing seed data, and built an edge-case seed in the meantime.
- **Verification:** The seed data deliberately contains each edge case (an IE customer paying in GBP, a GBP-only product, the last item in stock, expired and category coupons), and tests use them.

### 2. Choosing the stack: steering, correcting and overruling

- **Task:** Pick a framework, ORM and job queue that I can defend in an interview.
- **I asked:** First, pros and cons given my background (Express, Prisma). Then I reframed it: _"Imagine I have zero experience with either: which one is better to build with and explain?"_
- **AI proposed:** Fastify and Prisma (built-in validation and OpenAPI; mature, readable schema). For jobs it recommended **pg-boss** twice, because jobs could be enqueued in the same database transaction as the business change.
- **My evaluation:** I agreed on Fastify and Prisma. For jobs I chose **BullMQ + Redis**: it is the industry standard, and Bull Board makes retries visible. I accepted the cost, an outbox table to close the Postgres/Redis dual-write gap.
- **Decision:** Fastify, Prisma 7, BullMQ, and a transactional outbox.
- **Verification:** The outbox guarantees are covered by tests ([5](#5-outbox-relay-a-production-hang-found-by-a-test)).

### 3. AI knowledge vs installed versions

- **Task:** Scaffold the project with current libraries.
- **AI proposed and checked:** It queried the npm registry and read installed package sources instead of relying on memory. Findings:
  - `latest` TypeScript is 7.0 (the Go compiler), which `typescript-eslint` does not support yet, so TypeScript 6.0 is pinned.
  - The Prisma CLI's `latest` tag is an 8.0 release candidate, so 7.10.1 stable is pinned.
  - `prisma init` writes AI-agent skill folders into the repository, so it was tried in a scratch folder first.
  - BullMQ 6 needs a ready-made `ioredis` client in ES modules.
- **Where it still went wrong:** Its Prisma migration walkthrough was written for Prisma 6 (see the table above). I hit the runtime error and reported it. The AI traced it to a stale generated client using the file timestamps.
- **Decision:** Version-specific behaviour is verified against the installed version. Accepted risk: an `npm audit` advisory in the Prisma CLI, a development tool that is not part of the runtime.

### 4. Concurrency: selling the last item exactly once

- **Task:** Create orders that reserve stock and coupons safely when customers order at the same moment.
- **AI proposed:** Conditional updates inside one transaction:
  - stock: `UPDATE … SET inStock = inStock - qty WHERE id = ? AND inStock >= qty`;
  - coupon: `… WHERE status = 'available'`;
  - products locked in a fixed order to avoid deadlocks;
  - an `Idempotency-Key` stored at the start of the transaction, so a double click waits and replays the first response.
- **My evaluation:** I reviewed the diff and the file-by-file explanation before committing, and asked for plain-language walkthroughs ("two customers, one bookshelf") until I could explain the locking myself.
- **Verification:** Race tests:
  - 5 parallel orders for the last item give exactly one success and stock 0;
  - 2 parallel orders using one coupon give one success;
  - the same request sent twice at the same moment creates one order.

  A `pg` deprecation warning seen during these tests was traced to `@prisma/adapter-pg`, not our code, and logged as an open item.

### 5. Outbox relay: a production hang found by a test

- **Task:** Move outbox events from Postgres into BullMQ without losing or duplicating any.
- **AI proposed:** A relay using `FOR UPDATE SKIP LOCKED` so several worker instances can share the work, with BullMQ job id = outbox event id so a re-relay after a crash creates no duplicate.
- **What went wrong:** The test _"Redis is down, nothing is lost"_ timed out. `queue.add()` waits indefinitely for Redis. In production that would block the relay while it holds database row locks.
- **Decision:** Each add gets a 3-second limit, and the batch stops at the first Redis failure. An event that cannot be routed is recorded and skipped. A timed-out add that lands later is harmless, because the retry reuses the job id.
- **Verification:** 7 relay tests against real Postgres and Redis, including Redis down then recovered, and two relays running in parallel.
- **Later, a second gap:** every failed add counted towards the event's 20-attempt limit, Redis outages included. With about 3.5 seconds per round, a Redis outage of about 70 seconds set the oldest event aside for a human, and its payment stayed "processing". Stopping the batch at every failure also meant one bad event held back all the others. Now, after a failed add, the relay asks Redis a simple question: if Redis answers, the event is at fault, so it is counted and the relay moves on to the next event; if not, nothing is counted and the batch stops until the next round. Two new tests (25 rounds without Redis, then recovery; one failing event among good ones) failed before the change and pass after it.

### 6. Proving the tests can fail: mutation checks

- **Task:** Make sure the tests guard the rules, not just pass.
- **Approach:** For each new protection, the AI temporarily removed it, ran the tests, then restored it. I reviewed each result:

| Protection removed                    | Test that failed                          | What would have gone wrong                  |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------- |
| Irish VAT 23% → 21%                   | 5 unit and integration tests              | Wrong VAT charged to IE customers           |
| `inStock >= qty` in the stock update  | Race test: `[201, 201, 422, 422, 422]`    | The last bookshelf sold twice               |
| `jobId = outbox event id`             | Crash test: `expected 2 to be 1`          | Two confirmation emails for one payment     |
| `paymentStatus = 'pending'` in expiry | Concurrent sweepers: `expected 7 to be 4` | Orders expired twice, stock restocked twice |

- **Also:** Expiry is tested with an injectable "now" (no 10-minute waits), plus one end-to-end test where the real BullMQ schedule expires an order with no API call. That checks the brief's "independent of the browser" requirement automatically.

### 7. Payments: race tests that passed for the wrong reason

- **Task:** Payments with a mock provider and HMAC-signed webhooks. Two rules matter most: a customer is never charged twice, and an order is never both paid and expired.
- **AI proposed:**
  - the order row is locked while a payment starts, so only one attempt can run at a time;
  - each webhook event id is processed once (inbox row in the same transaction);
  - "paid" is a conditional update (`WHERE paymentStatus = 'pending'`), so whichever of payment and expiry commits first wins;
  - a payment that succeeds after the order expired is refunded automatically.

  All 29 new tests passed on the first run. That was a reason to check the tests, not to trust them.

- **What went wrong:** The mutation checks found two weak tests.
  - **Double "Pay" click.** With the row lock removed, the 3-request test still passed in one run. Repeating it showed it caught the bug only 4 times out of 5: the requests did not always overlap.
  - **Payment vs expiry.** The test checked "either paid or expired, never both" over 6 runs. Counting the outcomes showed expiry won all 24 races in 4 runs, so the "payment wins" branch was never executed. A final assertion (`outcomes.size >= 1`) could never fail.
- **Decision:**
  - The double-click test sends 6 parallel requests. Without the lock it now fails 8 times out of 8.
  - The race test gives each side a random head start of 0–15 ms. Over 24 races the result was 13 paid and 11 expired, all consistent. The always-true assertion was removed.
  - Each order of events also has its own deterministic test: "expiry first, late payment refunded" and "payment first, the sweep finds nothing".
  - **A product rule changed during review.** The plan said a confirmation arriving after the deadline is always refunded. The AI pointed out that this refunds a customer who clicked "Pay" at 9:59:59 only because the provider took two seconds. I chose: a payment started in time counts if the order is still waiting; otherwise it is refunded automatically. A fairer option (hold the reservation while a payment is processing) is documented as a production improvement, not built, to protect the schedule.
- **Verification:** Mutation checks on the final tests:

| Protection removed                      | Test that failed                                   | What would have gone wrong                              |
| --------------------------------------- | -------------------------------------------------- | ------------------------------------------------------- |
| Row lock when a payment starts          | Parallel "Pay" test: `[202, 202, 202]`, 3 attempts | The customer charged two or three times                 |
| `paymentStatus = 'pending'` on "paid"   | Late-payment test and the jittered race test       | An order both paid and expired; money kept, stock freed |
| Webhook inbox (event id processed once) | Repeated and simultaneous delivery tests           | A provider retry confirms the order twice               |
| Signature check                         | 4 signature tests and the provider retry test      | Anyone could post a fake "payment succeeded"            |
| 5-minute signature age limit            | "Older than 5 minutes" test                        | A captured webhook could be replayed later              |
| Deadline check when a payment starts    | "Refuses payment after the payment window" test    | Payment accepted after the 10 minutes                   |

Also run once by hand with the real API and worker processes: a declined payment, a retry, then a confirmed order with the full timeline. An unsigned webhook was rejected with 401.

### 8. Refunds: two layers against a double refund

- **Task:** Customers can refund a paid order once, even if they click twice or retry.
- **AI proposed:** The same pattern as payment and expiry: one conditional update `paid → refund_pending`. Of two requests at the same moment, only the first still finds the order `paid`; the second gets 409.
- **Verification:** A mutation check with a realistic bug, "read the status, then update without a condition", instead of just deleting the condition. Six parallel requests then returned `[202, 500, 500, 500, 500, 500]` and the test failed. The database still held **one** refund: the unique `Refund.orderId` constraint rejected the others.
- **Decision:** Both layers stay. The conditional update gives the customer a clean 409 and is the real guard. The unique constraint is the backstop, so a future bug produces an error instead of paying money back twice.

### 9. Refunds and backorders: an AI argument that was only half right

- **Task:** Decide what a refund does to stock. The brief says nothing about it.
- **AI proposed:** No restock (a refund returns money, not goods), but cancel the order's backordered units, "because they never existed, so they cannot have shipped".
- **My evaluation:** The second half was wrong as stated. If the supplier delivers stock after the order, the backordered unit can ship too. Releasing it then would show a desk for sale that is already in the customer's home. When I pointed out the case, the AI agreed and changed the rule. A backorder is only owed while stock is below zero, so a refund releases at most that much and never raises stock above zero.
- **Decision:** Release backorders on refund, capped at zero. Without a fulfilment module this is the safe middle: in the common case it clears the debt exactly, and at worst it leaves a little debt on the books. It never creates stock that may not exist.
- **Verification:** Two tests: a desk order with one unit backordered (stock −1 → 0, the units that were in stock stay sold), and one where a delivery arrived before the refund (−2 + 1 → 0, not +1). Mutation checks: removing the cap, the release or the backorder-only filter each fails a test.

### 10. Prices: "we should be careful with numbers"

- **Task:** Show catalogue prices including VAT.
- **AI proposed:** Calculate the shop price with the same rule as a one-unit line, so one item costs exactly the shown price. For several items it accepted a penny difference (VAT was rounded once per line), documented it in the assumptions and pinned it with a test: three £3.33 candles shown at £4.00 each cost £11.99.
- **My evaluation:** Documenting a mismatch is not the same as fixing it. A customer who sees £4.00 and pays £11.99 for three, not £12.00, stops trusting the numbers, and a reviewer would notice. I asked whether the shown price and the charged price could always agree.
- **Decision:** Round discount and VAT per unit, then multiply by the quantity. HMRC's VAT Notice 700 describes per-unit as well as per-line calculation (§17.5.2, and §17.6 for retailers), so this is a legitimate rule, and the shop window, the cart, the order and the email now always agree.
- **Verification:** A test over both countries, five prices and several quantities checks that n items cost exactly n × the shop price. The old per-line tests were rewritten on purpose, not adjusted until green. Mutation check: putting per-line rounding back fails 4 tests.

### 11. A structured review before submission

- **Task:** With every feature built and tested, decide whether the work is ready to submit.
- **I asked:** Not "is it done?", but one review question at a time: requirements vs assumptions, failure modes per flow, the smallest design, claims against evidence, invariants, a risk review of every PR, assumptions contradicted by the implementation, and what the simulations prove (prompts in the table at the top).
- **AI proposed:** For each question, a ranked list of findings with the code or source behind each one.
- **My evaluation:** Not every finding deserved a code change two days before submission. I fixed what could lose money or expose operations, and documented the rest as decisions with a trigger to revisit. I did not switch the queue to PostgreSQL, and I did not add authentication: both would be redesigns, not fixes.
- **Decision:** Fixed: refund confirmations must match the currency; the queue dashboard is off in production; the order page stops polling for expired orders. Added tests for two untested invariants (exact amount confirmed, prices frozen on the order). Documented: three implicit assumptions (#25–#27), the enumerable-orders trade-off and its production design, what the mock provider cannot prove, and the corrected HMRC wording.
- **Verification:** Each fix and each new test was mutation-checked (the protection removed on purpose, the test failing). 141 server and 18 web tests pass.

<!--
Template for new entries:

### N. Title
- **Task:**
- **I asked:**
- **AI proposed:**
- **My evaluation:** (what I agreed or disagreed with, and why)
- **Decision:**
- **Verification:**
-->
