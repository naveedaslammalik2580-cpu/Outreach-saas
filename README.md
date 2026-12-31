# Outreach Dashboard

A multi-tenant email outreach platform: Next.js 14 (App Router), TypeScript,
Tailwind CSS, Prisma, PostgreSQL via Supabase (Mumbai region), JWT auth, and
Gmail for outreach. Resend handles account email and incoming replies.

> GitHub Actions checks pull requests and pushes to `main`. Verify the deployed
> revision in the hosting dashboard and the external scheduler separately.
> See [Current status](#current-status) and [Known limits](#known-limits).

---

## The core model

Getting this hierarchy right is the whole architecture, and the three levels are
routinely confused.

| | What it is |
| --- | --- |
| **Workspace** | One tenant. The isolation boundary — nothing ever crosses it. |
| **Brand** | A permanent business identity inside a workspace: *Tetragenuis*, *Pentium Solution*, *TETRCPA*. |
| **Batch** | A group of leads, a sequence and a sending schedule reviewed and approved together. |
| **Sequence** | The initial email plus its follow-up steps, inside a batch. |

A brand can have many batches. Leads, senders, templates, batches,
message history, replies, follow-ups and queued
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

---

## Features

- **Multi-tenant workspaces** with `ADMIN` / `USER` roles.
- **Brand architecture** — brand-scoped leads, senders, templates,
  batches, history, replies, notifications, metrics and follow-ups; brands are
  archived, never casually deleted.
- **Approval-based outreach** — an imported set becomes a batch that a person
  reviews and approves once; the approved sequence then sends on its own. An
  approval fingerprint binds brand, sender, content, recipients and schedule, so
  a material edit invalidates it. Approval is separate from sending.
- **Lead management** — **Import Leads** accepts `.xlsx` **and** `.csv` through
  the same column-mapping, validation, dedupe and batch flow; pipeline stages;
  per-brand-per-owner duplicate rules.
- **Gmail own-mailbox sending** — each sender's owner connects their own Gmail
  via OAuth (send-only scope `gmail.send`, plus `openid`/`email` to identify
  the account; no inbox read). The connected Google account's email must match
  the sender account exactly. The refresh token is stored encrypted. Only the
  owner can send. Missing or disconnected mailboxes block outreach.
- **Open and click tracking** — both built. Opens use a signed tracking pixel;
  clicks rewrite outbound http(s) links through a signed redirect
  (`/api/track/click/…`). Unsubscribe and `mailto:` links are never rewritten.
  Dashboard shows Open Rate and Click Rate; Email History has a **Clicked**
  filter. Caveat: mail-scanner/security-gateway clicks (and Apple Mail Privacy
  opens) can inflate both — treat them as directional, not proof a human acted.
- **Performance** — admins see per-user sent counts with a Gmail/Resend
  provider breakdown in **Settings → Performance**; regular users see their own
  **My Performance** on the dashboard.
- **Compact UI** — page title in the top bar, one primary button in the tabs
  row, no explanatory lines or duplicate empty-state buttons. Keep new screens
  that way. Mock mode is fully removed (no `lib/mock`, no demo banner) — every
  screen reads real data.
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

---

## Current status

| Area | State |
| --- | --- |
| Frontend / backend | Working locally against the real database; pages consolidated into tabbed screens (Outreach, Resources, Settings). |
| Database | Supabase Postgres (Mumbai), connected and in local use. Schema: **38 models, 18 enums, 22 migrations** in `prisma/`. |
| Gmail sending | Built and **proven locally 2026-12-16** (connected sender → Gmail inbox). Google app is in **Testing** mode: max 100 test users, refresh tokens expire after **7 days**, so connections need periodic reconnect until the app is verified/published. |
| Resend | Account emails, incoming replies and historical delivery events. |
| Tracking | Open pixel + signed click redirect built (clicks added 2026-12-16). |
| Seed | Guarded development seed in `prisma/seed.ts`; demo logins exist **only if it has been seeded**. |
| Workers / cron | External scheduler calls `POST /api/cron/run` for each job in `lib/jobs/schedule.ts`. |
| Deployment | Verify the deployed commit in the hosting dashboard. CI runs lint, typecheck, build and unit tests. |
| Billing | `Plan` enum label only (`FREE`/`PRO`/`ENTERPRISE`). No Stripe, no plan limits enforced. |

---

## Safety controls

Five flags gate everything that touches the outside world. They are
**fail-closed**: missing, empty, or any value other than the exact lowercase
string `true` means disabled.

```
TRANSACTIONAL_EMAIL_ENABLED=false   # verification, password resets, welcome and invites
EMAIL_DELIVERY_ENABLED=false        # Gmail outreach
BACKGROUND_JOBS_ENABLED=false       # workers, cron, retries, dispatch
DATABASE_OPERATIONS_ENABLED=false   # all Prisma operations
ALLOW_EXTERNAL_DIAGNOSTICS=false    # outbound diagnostic calls
ALLOW_DATABASE_SEED=false           # the development seed
```

Do not flip one to get past a guard.

---

## Getting started

### Prerequisites

Node.js 22.x and a configured `.env` (see `.env.example`).

### Install

```bash
npm install
```

### Run the development server

```bash
cp .env.example .env
npm run dev
```

Then open **<http://127.0.0.1:3100>**.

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

Copy `.env.example` to `.env` and fill it in. **Never copy the real `.env`
anywhere, and never commit it.**

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Runtime connection. Transaction mode (6543). Must carry `pgbouncer=true&connection_limit=15&pool_timeout=20` — pages fire many parallel queries, and a tiny pool causes pool-timeout crashes. Authenticates as the restricted `outreach_app` role, **not** the owner. |
| `MIGRATION_DATABASE_URL` | DDL connection. Session mode (5432), schema owner. Used by every `npm run db:*` script. |
| `DIRECT_URL` | Session mode (5432). Prisma's own `directUrl`; set it to the same owner string as `MIGRATION_DATABASE_URL`. |
| `WORKER_DATABASE_URL` | Worker connection, restricted `outreach_worker` role. Only needed once `BACKGROUND_JOBS_ENABLED` is true. **No fallback** — the worker client refuses to start on any other role rather than quietly using `DATABASE_URL`. |
| `SEED_DATABASE_URL` | Seed connection. Falls back to `MIGRATION_DATABASE_URL`, then `DIRECT_URL`. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | 64-byte hex secrets. |
| `TRANSACTIONAL_EMAIL_ENABLED` | Set explicitly to `true` or `false` in production. Only lowercase `true` enables account mail, independently of Gmail outreach. |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Required for account email. Use a sender on a verified domain. |
| `RESEND_INBOUND_API_KEY` | Required for inbound fetching when the outbound key lacks read access. |
| `TRACKING_SECRET` | Required in production for signing tracking links. |
| `CRON_SECRET` | Shared with the external scheduler to authenticate job requests. Keep it private. |
| `RESEND_WEBHOOK_SECRET`, `RESEND_INBOUND_WEBHOOK_SECRET` | Use the outbound signing secret for email events and the inbound endpoint’s own signing secret for replies. The inbound handler falls back to the outbound secret when the inbound variable is absent. |
| `INBOUND_REPLY_ADDRESS` | Reply-To for inbound reply routing. Legacy `INBOUND_EMAIL_ADDRESS` still works as a fallback. |
| `NEXT_PUBLIC_APP_URL` | Public URL used in email links and the Gmail OAuth redirect. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Gmail mailbox OAuth (Google Cloud project with Gmail API enabled). Blank = Gmail connect feature off; Resend sending is unchanged. |
| `GOOGLE_REDIRECT_URI` | Optional override. Defaults to `<NEXT_PUBLIC_APP_URL>/api/mailbox/gmail/callback` — that exact URI must be registered on the Google OAuth client. |
| `ENCRYPTION_KEY` | 64-char hex. **Required for Gmail connect** — it encrypts stored refresh tokens. **Never change it after mailboxes are connected**, or every stored token becomes unreadable and each sender must reconnect. |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional. Blank disables Sentry. |

Password-reset / verification mail currently goes through Resend. With no
verified Resend domain it uses Resend's sandbox sender, which **only delivers
to the Resend account owner** — so reset mail does not reach real users yet.
Resend is the only account-email transport (Phase 1D removed the reserved
SMTP path). Reaching real users needs a verified Resend domain.

Generate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

Startup refuses, in production, a runtime pointed at the schema owner, a worker
on the owner connection, or any database URL exposed through `NEXT_PUBLIC_*`.

### Database commands

Migration authority is Prisma, and applied migrations are **immutable**.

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
| [TESTING.md](docs/TESTING.md) | Test layers and verification gates. |
| [OUTREACH_WORKFLOW.md](docs/OUTREACH_WORKFLOW.md) | Import → review → approval → send mechanics. |
| [EMAIL_DELIVERABILITY.md](docs/EMAIL_DELIVERABILITY.md) | SPF, DKIM, DMARC, warm-up. |

`AGENTS.md` holds the permanent operating rules for anyone — human or agent —
working in this repository.

---

## Project structure

```
app/
├── api/               REST endpoints (incl. mailbox/gmail OAuth, track/open+click)
├── dashboard/         Stat cards (incl. Click Rate), My Performance, tasks
├── outreach/          Tabbed batches, follow-ups, email history
├── resources/         Tabbed: templates, sender accounts
├── leads/  replies/  notifications/
├── settings/          Admin-only tabs: Brands, Team, Performance, Settings
├── batches/[id]/  leads/[id]/
└── (public)           login, register, reset, verify, privacy, terms

components/            Shared React components (ui/, brands/, leads/, batches/…)

lib/
├── api/               Response helpers, request validation, route constants
├── auth/              JWT, password policy, session version, withAuth wrapper
├── client/            Browser-side API wrappers and SWR hooks
├── config/            Environment and database-role validation
├── context/           Auth and brand React context
├── db/                Prisma client and the data-access layer
├── email/             Gmail outreach, Resend account mail and inbound replies, open/click
│                      tracking, rendering, suppression, transactional
├── jobs/              External cron job registry and schedules
├── names/  retry/  safety/  security/  server/  templates/  workflow/  xlsx/

prisma/
├── schema.prisma      38 models, 18 enums
├── migrations/        22 migrations — immutable
└── seed.ts            Guarded development seed (demo logins only if seeded)

tests/unit/            Unit suite (in-memory fakes)
tests/db/              Database tests (9 files)
tests/browser/         Playwright specs, run separately from CI
```

## Known limits

- **Scheduling requires an external trigger.** Confirm that the sequence
  worker and retries are configured in the deployed environment. The app
  registers no in-process timers. Legacy campaigns are retired. Existing
  messages stay in Email History and pending campaigns are never automatically
  converted into batches.
- **Gmail OAuth.** Check the publishing status in Google Cloud and verify that
  connected mailboxes remain authorized after access-token refresh.
- **Password reset and invite mail.** Production startup rejects a Resend
  sandbox address when account email is enabled. Test both flows with
  controlled recipients before opening registration.
- **No billing.** `Plan` is a label; no Stripe, no enforced limits.
- **Team invites, no 2FA.** An admin invites by email with a role and brand
  assignment (Settings → Team); the invitee sets their own name and password
  from a single-use link that expires in 7 days. Only the token hash is
  stored and the link is never returned by the API. There is no two-factor
  auth.
- **Replies inbound** needs Resend inbound configured (receiving domain,
  webhook, `RESEND_INBOUND_*`); without it, replies must be recorded manually.
- **Housekeeping** Verify the status of the old Sydney project before any infrastructure changes. Review dependencies periodically.

## License

Private — all rights reserved.
