# Testing

What each layer actually proves, and — more usefully — what it does not.

The recurring failure mode on this project has been treating a green unit suite
as evidence about the real system. It is not. The table below is the honest
summary; the sections explain each line.

| Layer | Status | Proves | Does **not** prove |
| --- | --- | --- | --- |
| Typecheck | ✅ passing | Types line up across 300+ files | Anything about behaviour |
| Lint | ✅ passing | No flagged patterns | Anything about behaviour |
| Unit suite | ✅ 257 passing | Logic against in-memory fakes | Any real database behaviour |
| Production compile | ⚠️ see below | Every route builds | Runtime correctness |
| Database structure | ✅ verified | Schema, constraints, grants, indexes | That the app can use them |
| Database integration | ❌ never run | — | — |
| Concurrency | ❌ never run | — | — |
| Browser | ❌ never run | — | — |
| Provider / email | ❌ never run | — | — |
| Deployment | ❌ never run | — | — |

---

## Commands

```bash
npm run typecheck     # tsc --noEmit, whole repo including prisma/seed.ts
npm run lint          # next lint over app, components, lib, middleware, scripts, tests
npm run test:unit     # clears .test-build, compiles, runs node:test
git diff --check      # whitespace
```

`test:unit` deletes `.test-build` before compiling. That matters: `tsc` never
removes stale output, so without the clean step a renamed or deleted test would
keep running from a leftover `.js` file and report passes for code that no
longer exists.

---

## Unit suite — 257 tests

`tests/unit/`, run by `node:test`. Covers brand access and owner privacy,
tenant isolation, lead uniqueness, import validation and rollback, campaign and
batch approval, dispatch and quota logic, session revocation, reply attribution,
retention rules, xlsx parsing, and the database-role startup checks.

**The limitation that matters.** These run against `tests/unit/helpers/fake-prisma.ts`,
an in-memory fake whose transactions execute **inline**. That means:

- A test showing "two workers cannot claim the same item" shows the *logic* is
  shaped correctly. It does **not** show the conditional `UPDATE` behaves as a
  lock under real concurrent connections.
- Quota reservation, work-item leases, import confirmation, webhook
  deduplication and the password-reset race are all in this category.

Real concurrency evidence requires multiple genuine database connections. That
is a Phase 8B gate and has not been done.

---

## Database structure — verified

Against the live Supabase project, read-only:

- 31 application tables, 15 enum types, 2 migrations, both healthy.
- Both ledger checksums match the committed migration files byte for byte.
- 174 explicitly created indexes, 85 foreign keys, 45 CHECK constraints.
- `anon` and `authenticated` hold **zero** privileges on any application table.
- Constraint behaviour was exercised by transactional smoke tests that always
  rolled back — cross-brand references, the four-part lead key, counter and
  approval CHECKs.

**Not proven:** that the application can actually use the schema. Prisma Client
has never issued a query against it.

---

## Production compile

```bash
npm run build
```

Run only with fabricated configuration and every capability flag off. The build
must not reach a database, a provider, or an external diagnostic endpoint — if
it does, that is a defect in build-time side effects, not something to work
around.

`instrumentation.ts` deliberately skips `validateEnv` and job initialisation
during `phase-production-build` for this reason.

---

## Browser testing — manual, not automated

`tests/browser/` holds Playwright specs, but they are **not** part of any
automated gate and have not been run against a real database. Phase 8C is a
manual checklist; it is in
[PHASE_8_RUNTIME_AND_INTEGRATION.md](PHASE_8_RUNTIME_AND_INTEGRATION.md) §11.

The safe way to look at the UI today is mock mode
(`NEXT_PUBLIC_MOCK_MODE=true`), which serves everything from in-memory fixtures
with three brands and members holding different assignments. Mock handlers are
deliberately **never more permissive** than the real API.

---

## What is deliberately never tested automatically

| | Why |
| --- | --- |
| Sending real email | No test may contact a provider. Every fixture address uses `.invalid` (RFC 6761), which can never resolve. |
| Workers and cron | `BACKGROUND_JOBS_ENABLED` stays false; nothing schedules a timer. |
| The seed | Needs two separate opt-ins and writes fictional data. |
| Destructive SQL | The Phase 7 reset refuses non-empty tables and is not part of any suite. |

---

## Gates before deployment

In order. None of these has been passed.

1. **Runtime role** — provision `outreach_app` LOGIN and point `DATABASE_URL` at
   it. Until then the app connects as the schema owner and every RLS policy is
   inert.
2. **Seed** — run the guarded seed, then unset the guard.
3. **Database integration** — brand isolation, owner privacy, lead uniqueness,
   campaign integrity, reply attribution and suppression against real data.
4. **Concurrency** — on multiple real connections.
5. **Browser** — the Phase 8C checklist.
6. **Provider** — a real send to a controlled address, once delivery is enabled.
7. **Deployment** — build, migrate, verify.
