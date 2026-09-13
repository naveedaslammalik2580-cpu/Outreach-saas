# Outreach Dashboard

A multi-tenant email outreach platform: Next.js 14 (App Router), PostgreSQL via
Supabase, Prisma, and two email providers (Brevo primary, Resend fallback).

> **Project status — 2026-09-10.** Under staged repair. The database schema is
> applied and structurally verified; the application has **never connected to
> it**, the development seed has never run, and no browser or provider testing
> has been done. See [Current status](#current-status) before deploying
> anything. This is not production-ready.

---

## The core model: Workspace → Brand → Campaign

Getting this hierarchy right is the whole architecture, and the three levels are
routinely confused.

| | What it is |
| --- | --- |
| **Workspace** | One tenant. The isolation boundary — nothing ever crosses it. |
| **Brand** | A permanent business identity inside a workspace: *Tetragenuis*, *Pentium Solution*, *TETRCPA*. |
| **Campaign** | One outreach initiative run **for** a brand — "Agency Partnership Outreach, September 2026". |
| **Batch** | One enrolment of specific recipients into a campaign's sequence, reviewed and approved as a unit. |
| **Sequence** | The initial email plus its follow-up steps, inside a batch. |

A brand has many campaigns. **A campaign is not a brand.** Leads, senders,
templates, campaigns, batches, message history, replies, follow-ups and queued
work all resolve to exactly one brand.

### Who can see what

Two **independent** checks, and both always apply:

```
brand scope  →  WHICH brands      (role + BrandMembership)
owner scope  →  WHOSE records     (within those brands)
```

| Role | Brands | Records inside them |
| --- | --- | --- |
| `ADMIN` | every brand in **their own** workspace | every record |
| `USER` | only brands granted via `BrandMembership` | only records they own |

Being assigned to a brand does **not** grant sight of a colleague's leads or
replies inside it. Neither role can ever reach another workspace, and an
inaccessible brand answers `404` rather than `403` so the difference cannot be
used to enumerate a tenant.

Full detail: **[docs/PHASE_6B_BRAND_ARCHITECTURE.md](docs/PHASE_6B_BRAND_ARCHITECTURE.md)**.

---

## Features

- **Multi-tenant workspaces** with `ADMIN` / `USER` roles.
- **Brand architecture** — brand-scoped leads, senders, templates, campaigns,
  batches, history, replies, notifications, metrics and follow-ups; brands are
  archived, never casually deleted.
- **Approval-based outreach** — an imported set becomes a batch that a person
  reviews and approves once; the approved sequence then sends on its own. An
  approval fingerprint binds brand, sender, content, recipients and schedule, so
  a material edit invalidates it. Approval is separate from sending.
- **Lead management** — `.xlsx` import with server-side validation (CSV is not
  supported), pipeline stages, and per-brand-per-owner duplicate rules.
- **Shared dispatch service** — one path to a provider, with capacity reserved
  *before* the call, idempotency keys, classified retries, and uncertain
  outcomes recorded rather than blindly resent.
- **Reply attribution** — replies resolve through the exact original `EmailLog`
  via provider identifiers, never by matching a recipient address.
- **Workspace-wide suppression** — a bounce, complaint or unsubscribe blocks
  that address across **every** brand in the workspace.
- **Sender accounts** with per-owner assignment, warm-up state, and a shared
  daily threshold reset at workspace-local midnight.
- **Auth** — JWT access + refresh with a server-controlled session version, so a
  password reset revokes every earlier credential immediately.
- **Safety controls** — five fail-closed capability flags (below).
- **Mock mode** — the whole UI runs on in-memory fixtures with no database or
  network. This is the safe way to look at the app today.

---

## Current status

| Area | State |
| --- | --- |
| Frontend | Statically reviewed. **Not browser-tested.** |
| Backend | Statically reviewed, unit-tested against in-memory fakes. |
| Database schema | Applied and structurally verified — 31 tables, 15 enums, 2 migrations. |
| Database integration | **Not tested.** The app has never connected to it. |
| Seed | Written, guarded, **never executed**. |
| Runtime DB role | **Not active.** The app would still connect as the schema owner. |
| Providers / email | Never contacted. Delivery disabled. |
| Workers / cron | Never started. |
| Deployment | Never performed. |

Authoritative detail: **[docs/PHASE_8_RUNTIME_AND_INTEGRATION.md](docs/PHASE_8_RUNTIME_AND_INTEGRATION.md)**.

---

## Safety controls

Five flags gate everything that touches the outside world. They are
**fail-closed**: missing, empty, or any value other than the exact lowercase
string `true` means disabled.

```
EMAIL_DELIVERY_ENABLED=false        # provider calls and sending
BACKGROUND_JOBS_ENABLED=false       # workers, cron, retries, dispatch
DATABASE_OPERATIONS_ENABLED=false   # all Prisma operations
ALLOW_EXTERNAL_DIAGNOSTICS=false    # outbound diagnostic calls
ALLOW_DATABASE_SEED=false           # the development seed
```

Do not flip one to get past a guard.

---

## Getting started

### Prerequisites

Node.js ≥ 20. Nothing else is needed for mock mode.

### Install

```bash
npm install
```

### Run in mock mode — the safe default

Mock mode serves the entire UI from in-memory fixtures: no database, no
provider, no network. It includes three brands, an admin, and two members with
different brand assignments, so the access rules are visible immediately.

```bash
cp .env.example .env        # then set NEXT_PUBLIC_MOCK_MODE=true
npm run dev
```

Then open **<http://127.0.0.1:3100>**.

Mock mode is **ignored entirely in production builds** — `next.config.js`
replaces the mock modules with stubs that throw.

### The development port is fixed at 3100

`npm run dev` runs `next dev --hostname 127.0.0.1 --port 3100`. The port is in the
script rather than left to Next's default so a plain `npm run dev` cannot quietly
start on 3000 while you are opening 3100 and seeing nothing.

### Running a second dev server

Every `next` process shares one build directory regardless of its `--port`. A
second server started on another port recompiles into the same `.next` and
invalidates the first server's chunks, after which the first server answers 404
for its own CSS and JavaScript — the page still returns 200 but arrives as raw
unstyled HTML, which is easy to mistake for a Tailwind problem.

Give the second server its own build directory:

```bash
NEXT_DIST_DIR=.next-scratch npm run dev -- --port 3101
```

The trailing `--port` overrides the one in the script, `--hostname` is inherited,
and `.next-*` is git-ignored. If the interface ever loads unstyled, check whether a
stray `next` process is running, then stop it, delete `.next`, and start one
server.

### Run against a real database

Only do this once you have read
[docs/PHASE_8_RUNTIME_AND_INTEGRATION.md](docs/PHASE_8_RUNTIME_AND_INTEGRATION.md);
the runtime database role is not yet provisioned.

Copy `.env.example` to `.env` and fill it in. **Never copy the real `.env`
anywhere, and never commit it.**

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Runtime connection. Transaction mode (6543), needs `pgbouncer=true`. Authenticates as the restricted `outreach_app` role, **not** the owner. |
| `MIGRATION_DATABASE_URL` | DDL connection. Session mode (5432), schema owner. Used by every `npm run db:*` script. |
| `DIRECT_URL` | Session mode (5432). Prisma's own `directUrl`; set it to the same owner string as `MIGRATION_DATABASE_URL`. |
| `WORKER_DATABASE_URL` | Worker connection, restricted `outreach_worker` role. Only needed once `BACKGROUND_JOBS_ENABLED` is true. **No fallback** — the worker client refuses to start on any other role rather than quietly using `DATABASE_URL`. |
| `SEED_DATABASE_URL` | Seed connection. Falls back to `MIGRATION_DATABASE_URL`, then `DIRECT_URL`. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | 64-byte hex secrets. |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Transactional auth email. |
| `BREVO_API_KEY` | Primary outreach provider. |
| `RESEND_WEBHOOK_SECRET`, `BREVO_WEBHOOK_SECRET`, `RESEND_INBOUND_WEBHOOK_SECRET` | Webhook signature verification. |
| `INBOUND_EMAIL_ADDRESS` | Reply-To for inbound reply routing. |
| `NEXT_PUBLIC_APP_URL` | Public URL used in email links. |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional. Blank disables Sentry. |

`ENCRYPTION_KEY` is optional today: `lib/security/encryption.ts` exists but
nothing calls it yet. It is validated for shape when present.

Generate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

Startup refuses, in production, a runtime pointed at the schema owner, a worker
on the owner connection, or any database URL exposed through `NEXT_PUBLIC_*`.

### Database commands

Migration authority is Prisma, and the two applied migrations are **immutable**.

```bash
npm run db:migrate:status   # read-only
npm run db:migrate:deploy   # apply pending migrations
npm run db:seed             # development seed; needs both opt-in flags
```

Every `db:*` script is gated by `DATABASE_OPERATIONS_ENABLED` and runs through
`scripts/with-migration-url.cjs`, which uses `MIGRATION_DATABASE_URL` when set —
falling back to `DIRECT_URL` — and **refuses to run DDL as a restricted runtime
role**. Prisma's schema still reads `DIRECT_URL` for `directUrl`; the wrapper
supplies it, so both work.

`db:push` and `db:migrate` (`migrate dev`) exist but **must not** be run against
the Supabase project — they bypass or rewrite migration history.

---

## Testing

```bash
npm run typecheck
npm run lint
npm run test:unit      # clears stale compiled output first
```

What each layer does and does not prove:
**[docs/TESTING.md](docs/TESTING.md)**.

---

## Documentation

**Current and authoritative**

| Document | Covers |
| --- | --- |
| [PHASE_6B_BRAND_ARCHITECTURE.md](docs/PHASE_6B_BRAND_ARCHITECTURE.md) | Brand model, access rules, scoping, suppression decision. **The architecture reference.** |
| [PHASE_8_RUNTIME_AND_INTEGRATION.md](docs/PHASE_8_RUNTIME_AND_INTEGRATION.md) | Current runtime state, the role blocker, remaining gates. **Read before deploying.** |
| [PHASE_8_SYSTEM_AUDIT_AND_CLEANUP.md](docs/PHASE_8_SYSTEM_AUDIT_AND_CLEANUP.md) | Full system map, route matrix, dead-code register. |
| [TESTING.md](docs/TESTING.md) | Test layers and verification gates. |
| [OUTREACH_WORKFLOW.md](docs/OUTREACH_WORKFLOW.md) | Import → review → approval → send mechanics. |
| [EMAIL_DELIVERABILITY.md](docs/EMAIL_DELIVERABILITY.md) | SPF, DKIM, DMARC, warm-up. |

**Database operations**

| Document | Covers |
| --- | --- |
| [PHASE_6_DATABASE_BASELINE.md](docs/PHASE_6_DATABASE_BASELINE.md) | Schema, constraints, indexes, retention, Supabase access design. |
| [PHASE_7_DATABASE_APPLICATION.md](docs/PHASE_7_DATABASE_APPLICATION.md) | How the baseline was applied and verified. |

**Historical** — kept as the record of how the system got here, not as current
guidance: [PHASE_4D_CLEANUP.md](docs/PHASE_4D_CLEANUP.md),
[PHASE_5_BACKEND.md](docs/PHASE_5_BACKEND.md).

`AGENTS.md` holds the permanent operating rules for anyone — human or agent —
working in this repository.

---

## Project structure

```
app/
├── api/               REST endpoints (see the route matrix in the audit doc)
├── brands/            Brand management (admin)
├── batches/           Approved outreach batches and the review wizard
├── campaigns/  leads/  replies/  followups/  templates/
├── sender-accounts/  notifications/  activity/  emails/
├── dashboard/  team-performance/  settings/
└── (public)           login, register, reset, verify, privacy, terms

components/            Shared React components (ui/, brands/, leads/, batches/…)

lib/
├── api/               Response helpers, request validation, route constants
├── auth/              JWT, password policy, session version
├── client/            Browser-side API wrappers and SWR hooks
├── config/            Environment and database-role validation
├── context/           Auth and brand React context
├── db/                Prisma client and the data-access layer
├── email/             Providers, rendering, suppression, transactional
├── jobs/              Cron definitions and locking (never started)
├── mock/              Development-only in-memory API + production stubs
├── retry/  safety/  security/  server/  utils/  webhooks/  workflow/  xlsx/
middleware/            Authentication wrapper

prisma/
├── schema.prisma      31 models, 15 enums
├── migrations/        2 applied migrations — immutable
├── sql/phase7/        Inventory, reset, security and verification SQL
└── seed.ts            Guarded development seed (never executed)

tests/unit/            Unit suite (in-memory fakes)
tests/browser/         Playwright specs — manual, not run in CI
```

## License

Private — all rights reserved.
