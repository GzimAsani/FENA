# AI-assisted development log

Tool: Claude Code (Claude Opus) in VS Code. A few representative interactions, not the full history.

## 1. Requirements analysis (day 1)

**Prompt (summary):** I pasted the assessment PDF and the job description: *"Analyse it first and let's brainstorm. What is the plan? How long should it take?"*

**What AI added:** It went through the data structures for implied rules I hadn't listed yet:
- `priceList` currencies are optional, so some products can't be sold in some currencies.
- `orderCurrency` and `deliveryCountry` are independent fields, so price and VAT have to be looked up separately.
- Coupons have an `expired` flag but no `used` flag, which leaves single-use undefined.
- The order counters have to be maintained by the orders module.

It also mapped the job description's must-haves (idempotency, retries, signed requests) to concrete features.

**My decisions:** I accepted the rules analysis and turned it into [ASSUMPTIONS.md](ASSUMPTIONS.md). I turned the estimate into a day-by-day schedule ([PLAN.md](PLAN.md)), and I chose to email the recruiter about the missing seed data only. All business ambiguities are documented as assumptions rather than sent as questions.

## 2. Technology research and correcting the AI

**Prompt (summary):** *"Give me pros and cons for each option, assuming I have zero experience with either."* (Express vs Fastify, Prisma vs Drizzle, pg-boss vs BullMQ, Vite vs Next.js, Mantine vs MUI vs SCSS.)

**Caught and corrected:** The first comparison said Prisma was weak at the atomic conditional updates this module relies on. In a follow-up comparison the claim was corrected as overstated, and I checked it against the Prisma docs. `updateMany({ where: { id, status: 'pending' } })` compiles to a single conditional `UPDATE` and returns a row count, which is all the state transitions need. Only `FOR UPDATE SKIP LOCKED` (the outbox relay) needs raw SQL.

**Where I overruled the recommendation:** The AI recommended pg-boss, a Postgres-backed queue, because a job can be enqueued in the same transaction as the business change. I chose **BullMQ + Redis** instead: it is the more widely used tool and it gives operational visibility (Bull Board). I accepted the cost of a transactional outbox table to close the Redis/Postgres dual-write gap.

## 3. Scaffolding: checking versions instead of trusting defaults

**Prompt (summary):** *"Scaffold the monorepo: Fastify, Prisma, BullMQ, Vite/React/Mantine."*

**What the check found:** Before installing, the AI queried the npm registry for current versions and their compatibility instead of relying on what it remembered. Three things it would have got wrong otherwise:
- The `latest` tag of `typescript` is 7.0, the new Go-based compiler. `typescript-eslint` only supports `<6.1`, so I pinned **TypeScript 6.0**.
- The `latest` tag of the `prisma` CLI points to an **8.0 release candidate**, while `@prisma/client` is on 7.10.1. Both are pinned to the stable **7.10.1**.
- `prisma init` writes AI-agent skill folders into the repository. I tried it in a scratch folder first and wrote the Prisma files by hand instead.

**Known and accepted:** `npm audit` reports a ReDoS advisory in a transitive dependency of the Prisma **CLI**. The CLI is a development and migration tool and is not part of the runtime, so I accept it and track it until Prisma ships a fix.

## 4. An AI instruction that was wrong for the installed version

**Context:** I asked for a step-by-step Prisma migration walkthrough so I could practise on a throwaway model.

**What went wrong:** The steps said `prisma migrate dev` also regenerates the TypeScript client. That was true in Prisma 6 but not in Prisma 7. The migration created the table, but `prisma.productReview` was `undefined` at runtime (`Cannot read properties of undefined (reading 'create')`).

**How it was found and fixed:** I reported the error. The AI then checked the generated client folder, saw from the file timestamps that it was from the previous day, and ran `prisma generate`. To stop this recurring, `npm run db:migrate` now runs `prisma migrate dev && prisma generate`.

**Takeaway:** AI knowledge lags behind library releases. Version-specific behaviour gets verified against the installed version.

## 5. Checking that the tests can actually fail

**Context:** The first run of the catalogue and quote tests passed 47 out of 47.

**What I did:** A suite that passes on its first run proves little unless it can fail. So I asked for a quick mutation check: temporarily change Irish VAT from 23% to 21%. Five tests failed, across both the unit and integration suites, each pointing at the VAT rule. Then the value was restored.

**A guard-rail moment:** The AI's first attempt restored the file with `git checkout <file>`. That command would also have discarded other uncommitted changes in the same file. The Claude Code permission system blocked it, and the change was undone by editing the value back instead.

## 6. Proving the overselling protection works

**Context:** Order creation reserves stock with a conditional update: `UPDATE … SET inStock = inStock - qty WHERE id = ? AND inStock >= qty`. A race test fires 5 parallel orders for the last item in stock and expects exactly one success.

**Verification:** I wanted proof that the test really depends on that condition. So I temporarily removed `inStock >= qty`. The test failed with `[201, 201, 422, 422, 422]`: two customers bought the last bookshelf, because both requests had read "1 in stock" before either one wrote. With the condition restored, Postgres re-checks it after waiting for the other transaction's row lock, and only one order succeeds.

**Also investigated rather than ignored:** A `pg` deprecation warning appeared during the parallel tests. Tracing it with `--trace-deprecation` showed it comes from inside `@prisma/adapter-pg`, not from our code. It is recorded as an open item.

## 7. Outbox relay: library changes and a hang found by a test

**Library check before coding:** The AI read the installed BullMQ 6 sources instead of relying on memory, and found two changes from the versions it knew. BullMQ no longer bundles a Redis client, and in native ES modules it needs a ready-made `ioredis` instance rather than connection options. It also turned out BullMQ 6 can use PostgreSQL as a queue backend, which is noted as an alternative.

**A test exposed a production problem:** The test "Redis is down, nothing is lost" timed out. `queue.add()` does not fail when Redis is unreachable. It waits indefinitely, which in production would block the relay while it holds database row locks. Fix: each add gets a 3-second limit, and the batch stops at the first Redis failure. An event that cannot be routed is recorded and skipped. A timed-out add that lands later is harmless, because the retry uses the same job id.

**Mutation check:** Removing `jobId: row.id` made the crash-recovery test fail with `expected 2 to be 1`, meaning one event became two jobs, which would mean two confirmation emails.

## 8. Payment expiry: testing time without waiting, and one real end-to-end run

**Approach:** The expiry function takes `now` as a parameter, so the tests can say "pretend it is 10 minutes later" instead of waiting. One end-to-end test runs the real BullMQ schedule and worker, with a 200 ms interval, and polls until the order flips to `expired` with no API call. That is the brief's "must not depend on the customer or the browser" requirement, checked automatically.

**Mutation check:** Removing `paymentStatus: 'pending'` from the expiry's conditional update made the "two sweepers at once" test fail with `expected 7 to be 4`: orders were expired twice, so stock was restocked twice and the abandoned counter was inflated.

<!-- Add more entries as we go: implementation, review, bugs found in generated code. -->
