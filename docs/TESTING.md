# Testing

What each layer actually proves, and — more usefully — what it does not.

The recurring failure mode on this project has been treating a green unit suite
as evidence about the real system. It is not. The table below is the honest
summary; the sections explain each line.

GitHub Actions runs lint, typecheck, the production compile and unit tests on pull requests and pushes to `main`. See [the workflow](../.github/workflows/ci.yml). Verify deployment separately.

| Layer | Status | Proves | Does **not** prove |
| --- | --- | --- | --- |
| Typecheck | CI | Types line up across the repo | Anything about behaviour |
| Lint | CI | No flagged patterns | Anything about behaviour |
| Unit suite | CI with Node.js 22 | Logic against in-memory fakes | Any real database behaviour |
| Database tests | Separate suite in `tests/db/` | Behaviour against a real database when run | Concurrency under load |
| Production compile | CI | Every route builds | Runtime correctness |
| Provider / email | ✅ Gmail proven locally 2026-12-16 | A connected sender's mail arrives via their own Gmail | Resend deliverability, inbound replies |
| Browser | Manual local checks | Screens work in a real browser locally | Automated regression coverage |
| Concurrency | ❌ not proven | — | — |
| Deployment | Check hosting dashboard | Running revision | Runtime health |

---

## Commands

```bash
npm run typecheck     # tsc --noEmit, whole repo including prisma/seed.ts
npm run lint          # next lint over app, components, lib, middleware, scripts, tests
npm run test:unit     # clears .test-build, compiles, runs node:test
npm run test:db       # database tests (tests/db/) — needs a real database
git diff --check      # whitespace
```

`test:unit` deletes `.test-build` before compiling. That matters: `tsc` never
removes stale output, so without the clean step a renamed or deleted test would
keep running from a leftover `.js` file and report passes for code that no
longer exists.

---

## Unit suite

`tests/unit/`, run by `node:test`. Covers brand access and owner
privacy, tenant isolation, lead uniqueness, import validation and rollback
(`.xlsx` and `.csv`), batch approval, dispatch and quota logic,
session revocation, reply attribution, retention rules, xlsx parsing, Gmail
mailbox routing, open/click tracking tokens, and the database-role startup
checks. Do not quote a passing count you have not just run — counts in old
docs went stale repeatedly.

**The limitation that matters.** These run against `tests/unit/helpers/fake-prisma.ts`,
an in-memory fake whose transactions execute **inline**. That means:

- A test showing "two workers cannot claim the same item" shows the *logic* is
  shaped correctly. It does **not** show the conditional `UPDATE` behaves as a
  lock under real concurrent connections.
- Quota reservation, work-item leases, import confirmation, webhook
  deduplication and the password-reset race are all in this category.

Real concurrency evidence requires multiple genuine database connections and
has not been done.

---

## Database — in local use

- Schema in `prisma/schema.prisma`: **35 models, 18 enums**; **15 migrations**
  in `prisma/migrations/` (applied migrations are immutable).
- The app connects and runs locally against Supabase Postgres (Mumbai).
  `DATABASE_URL` must carry `pgbouncer=true&connection_limit=15&pool_timeout=20`;
  a tiny pool caused pool-timeout crashes because pages fire many parallel
  queries.
- `tests/db/` (9 files) covers real-database behaviour when run against a
  database you are authorised to use. Never point tests at production data
  without explicit approval.

---

## Production compile

```bash
npm run build
```

Run only with fabricated configuration and every capability flag off. The build
must not reach a database, a provider, or an external diagnostic endpoint — if
it does, that is a defect in build-time side effects, not something to work
around.

`instrumentation.ts` deliberately skips `validateEnv`
during `phase-production-build` for this reason.

---

## Browser testing

The Playwright specs in `tests/browser/` run separately from CI. Several still expect mock workflows. Use isolated fixtures and confirm the target environment before running them. Record the screens and interactions checked.

---

## What is deliberately never tested automatically

| | Why |
| --- | --- |
| Sending real email | No automated test may contact a provider. Fixture addresses use `.invalid` (RFC 6761), which can never resolve. The 2026-12-16 Gmail proof was a manual, user-approved send, not a test. |
| Workers and cron | Automated tests keep `BACKGROUND_JOBS_ENABLED` false; nothing schedules a timer. |
| The seed | Needs two separate opt-ins and writes fictional data. |
| Destructive SQL | Not part of any suite. |

---

## Gates before deployment

Check the configured deployment target and revision in the hosting dashboard.

1. **Background jobs** Verify the external scheduler calls `POST /api/cron/run` for each entry in `lib/jobs/schedule.ts`. Server startup registers no timers.
2. **Google app verification** Check the OAuth publication status, allowed users and refresh-token lifetime in the Google console.
3. **Password-reset mail** — Resend sandbox sender only delivers to the Resend
   account owner. Resend is the only account-email transport (Phase 1D);
   a verified Resend domain is needed to reach real users.
4. **Inbound replies** — configure Resend inbound (receiving domain, webhook,
   `RESEND_INBOUND_*`) or replies stay manual-only.
5. **Concurrency** — prove quota/lease behaviour on multiple real connections.
6. **Dependencies and CI** Review dependency changes and the latest workflow result for the release commit.
7. **Housekeeping** — shut down the old Sydney Supabase project.
