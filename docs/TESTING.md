# Testing

What each layer actually proves, and — more usefully — what it does not.

The recurring failure mode on this project has been treating a green unit suite
as evidence about the real system. It is not. The table below is the honest
summary; the sections explain each line.

Status as of **2026-12-16**. The app now runs locally against the real
Supabase (Mumbai) database, and Gmail own-mailbox sending was proven end to
end locally on 2026-12-16. It is still **not deployed** (Vercel disconnected
from GitHub), and there is no CI — every gate below is run by hand.

| Layer | Status | Proves | Does **not** prove |
| --- | --- | --- | --- |
| Typecheck | Run by hand | Types line up across the repo | Anything about behaviour |
| Lint | Run by hand | No flagged patterns | Anything about behaviour |
| Unit suite | 62 test files | Logic against in-memory fakes | Any real database behaviour |
| Database tests | 9 files (`tests/db/`) | Behaviour against a real database when run | Concurrency under load |
| Production compile | See below | Every route builds | Runtime correctness |
| Database integration | ✅ in local use | App reads/writes the real schema (35 models, 18 enums, 15 migrations) | Production-scale behaviour |
| Provider / email | ✅ Gmail proven locally 2026-12-16 | A connected sender's mail arrives via their own Gmail | Brevo/Resend deliverability, inbound replies |
| Browser | Manual local checks | Screens work in a real browser locally | Automated regression coverage |
| Concurrency | ❌ not proven | — | — |
| Deployment | ❌ not deployed | — | — |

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

`tests/unit/` (62 files), run by `node:test`. Covers brand access and owner
privacy, tenant isolation, lead uniqueness, import validation and rollback
(`.xlsx` and `.csv`), campaign and batch approval, dispatch and quota logic,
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

`instrumentation.ts` deliberately skips `validateEnv` and job initialisation
during `phase-production-build` for this reason.

---

## Browser testing — manual, not automated

`tests/browser/` holds 4 Playwright spec files, but they are **not** part of
any automated gate (no CI). Day-to-day verification is manual local browser
checks plus the unit/db suites. When you verify a UI change, say exactly what
you opened and saw — a green unit suite is not browser evidence.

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

The app is not deployed and Vercel is disconnected from GitHub (pushes do not
deploy). Before any deploy:

1. **Background jobs** — `node-cron` runs in-process and will not work on
   Vercel serverless as-is. Move scheduling to an external cron / always-on
   worker first, or sequences and retries silently stop.
2. **Google app verification** — Gmail connect works, but the Google app is in
   Testing mode (100 test users, 7-day refresh-token expiry). Publish/verify
   it, or expect weekly reconnects.
3. **Password-reset mail** — Resend sandbox sender only delivers to the Resend
   account owner. Planned fix (decided 2026-12-16, not built): free domain
   mailbox + SMTP sending. No Resend domain verification.
4. **Inbound replies** — configure Resend inbound (receiving domain, webhook,
   `RESEND_INBOUND_*`) or replies stay manual-only.
5. **Concurrency** — prove quota/lease behaviour on multiple real connections.
6. **Dependencies / CI** — packages are old (29 npm audit vulnerabilities at
   last count, 2026-12-16) and there is no CI; add at least
   typecheck + lint + unit on push.
7. **Housekeeping** — shut down the old Sydney Supabase project.
