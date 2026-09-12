# Phase 8 — runtime hardening and database integration

**Phase 8A: PARTIAL (still). Phase 8B: BLOCKED, not started.**

Two Phase 8A attempts are recorded here. Read **§0 first** — it is the current
state. §1–§12 are the first attempt, preserved because the migration, the
index-selection reasoning and the catalog evidence in them are still accurate.

The forward index migration is applied and verified. The half of Phase 8A that
depends on restricted-role credentials is **still not verified**: the roles now
have `LOGIN` and the connection variables are configured, but the two restricted
URLs carry an unusable host, so no connection as `outreach_app` or
`outreach_worker` has ever succeeded. Phase 8B remains gated behind that, so the
seed was **not** run.

This document is not a claim that runtime access is hardened. It records what
was done, what is still open, and exactly what has to happen to unblock it.

| | |
| --- | --- |
| Starting commit (attempt 1) | `316edce` |
| Commit 1 (pre-apply) | `8c13abb` — `perf: add runtime database indexes` |
| Commit 2 (attempt 1 document) | `7d7b894` |
| Starting commit (attempt 2) | `ce497f9` — clean working tree |
| Attempt 2 date | 2026-09-12 |
| Target project | `pshgednlxgrrsbyqvagl` — PostgreSQL 17.6, `ap-southeast-2` |

---

## 0. Second Phase 8A attempt — 2026-09-12 — still BLOCKED

Starting commit `ce497f9`, working tree clean, branch
`repair/phase-0-safe-baseline`.

The operator has since granted `LOGIN` to both restricted roles and added the
connection variables. **Every part of that configuration is correct except one
field, and that field blocks the whole connection phase.**

### 0.1 The blocker

`DATABASE_URL` and `WORKER_DATABASE_URL` have a **literal placeholder
hostname** — the template token from §5's runbook was left in place of the real
pooler host. The host is a single DNS label, so it cannot resolve, and neither
URL can open a connection.

Nothing else about either URL is wrong. Classified without emitting any value:

| Check | `DATABASE_URL` | `WORKER_DATABASE_URL` |
| --- | --- | --- |
| Present, parses as a URL | yes | yes |
| Role in username | `outreach_app` ✅ | `outreach_worker` ✅ |
| Project ref in username | `pshgednlxgrrsbyqvagl` ✅ | `pshgednlxgrrsbyqvagl` ✅ |
| Port / mode | 6543, transaction pooler ✅ | 6543, transaction pooler ✅ |
| `pgbouncer=true` | present ✅ | present ✅ |
| `sslmode` | `require` ✅ | `require` ✅ |
| Database | `postgres` ✅ | `postgres` ✅ |
| Password present, distinct from the owner's | yes ✅ | yes ✅ |
| **Hostname** | **literal placeholder, single label ❌** | **literal placeholder, single label ❌** |

The owner connections are correct and usable:

| Check | `DIRECT_URL` | `MIGRATION_DATABASE_URL` |
| --- | --- | --- |
| Role | `postgres` ✅ | `postgres` ✅ |
| Project ref | matches ✅ | matches ✅ |
| Port / mode | 5432, session ✅ | 5432, session ✅ |
| Host shape | real 4-label `*.pooler.supabase.com` ✅ | same host ✅ |

`SEED_DATABASE_URL` is **absent**. That is acceptable: `prisma/seed.ts` falls
back to `MIGRATION_DATABASE_URL`, and both seed guards are off.

Credential separation was confirmed as a boolean only — the runtime, worker and
owner passwords are three **different** values.

### 0.2 Why this stopped the phase before connecting

Phase 8A's own rule is to stop before connecting when a required URL is
malformed, rather than connect anyway and report a half-verified result. A
placeholder host is malformed. So **no connection was attempted on any of the
four variables**, including the two owner URLs — re-reading the catalog as the
owner would have added nothing, because the owner's behaviour was already
recorded in §3, §7 and §9, and what Phase 8A actually has to prove is that the
*restricted* roles authenticate.

Consequently the following remain **unverified** — neither passed nor failed:

- Actual `current_user` for all four connection variables.
- Role attributes re-read after the `LOGIN` grant.
- Application-role permission results, positive reads and negative DDL alike.
- Worker-role permission results, including the `RefreshToken` denial.
- Live migration-status and ledger-checksum re-confirmation.
- RLS and browser-role re-confirmation against the live catalog.
- Before/after database counts.

### 0.3 The fix — one field, for the operator

In `.env`, replace the placeholder host in `DATABASE_URL` and
`WORKER_DATABASE_URL` with **the same hostname already present in
`DIRECT_URL`**. Leave everything else on those two lines exactly as it is — the
role, project ref, port 6543, `pgbouncer=true`, `sslmode=require` and the
passwords are all already correct.

This session did not edit `.env`, and must not: the file holds real credentials.

### 0.4 An honest limitation of the startup check

`assertSafeDatabaseRoles` **passes this misconfiguration** — it returned zero
problems against the real environment in both strict and non-strict mode. That
is correct behaviour rather than a bug: the check validates the *role* a URL
authenticates as, and deliberately never inspects or resolves a host. But it
does mean the role check is not a reachability check, and a placeholder host is
caught only when something actually tries to connect.

### 0.5 What was completed in this attempt

Everything that does not require a database connection.

**Operational controls — all confirmed still disabled, none modified:**

```
EMAIL_DELIVERY_ENABLED=false       BACKGROUND_JOBS_ENABLED=false
DATABASE_OPERATIONS_ENABLED=false  ALLOW_DATABASE_SEED=false
ALLOW_EXTERNAL_DIAGNOSTICS=false   NEXT_PUBLIC_MOCK_MODE=false
```

No `NEXT_PUBLIC_*` variable contains a connection string. `.env` is ignored via
`.gitignore:13` and is untracked.

**Migration separation, with fabricated unroutable URLs and non-connecting
`--version` or refused commands only. All seven cases pass, and no output
contained a URL, host or password:**

| Case | Result |
| --- | --- |
| Owner `MIGRATION_DATABASE_URL` overrides a different `DIRECT_URL` | forwarded into Prisma's `DIRECT_URL` contract, `role=postgres`, exit 0 |
| `MIGRATION_DATABASE_URL` as `outreach_app` | refused, exit 1, names the variable only |
| `MIGRATION_DATABASE_URL` as `outreach_worker` | refused, exit 1, names the variable only |
| `MIGRATION_DATABASE_URL` as `supabase_admin` | allowed, exit 0 |
| `DIRECT_URL` only, `MIGRATION_DATABASE_URL` unset | back-compat preserved, exit 0 |
| Neither set | refused, exit 1, names both variables |
| No Prisma command given | refused, exit 2 |

**Correction to the brief's premise:** **five**, not six, `db:*` scripts route
through `scripts/with-migration-url.cjs` — `db:push`, `db:migrate`, `db:studio`,
`db:migrate:deploy` and `db:migrate:status`. The sixth, `db:seed`, deliberately
does not: `prisma/seed.ts` resolves its own privileged connection
(`SEED_DATABASE_URL` → `MIGRATION_DATABASE_URL` → `DIRECT_URL`, logging only the
chosen **variable name**) behind two capability guards, so routing it through the
wrapper would be redundant. No schema-changing Prisma command was run, and the
read-only `migrate status` was **not** run either, because it connects.

**Runtime validation, exercised against the real `databaseRoleProblems` with
fabricated values. 13 cases, all now correct:**

| Case | Expected | Result |
| --- | --- | --- |
| `DATABASE_URL` as `postgres` | reject | reject |
| `DATABASE_URL` as `supabase_admin` | reject | reject |
| `DATABASE_URL` as `outreach_worker` | reject | reject — **see §0.6** |
| `DATABASE_URL` as `outreach_app` | accept | accept |
| `DATABASE_URL` missing | reject | reject |
| `DATABASE_URL` unparseable | reject | reject |
| `WORKER_DATABASE_URL` as `postgres`, jobs on | reject | reject |
| `WORKER_DATABASE_URL` as `outreach_worker`, jobs on | accept | accept |
| `WORKER_DATABASE_URL` as `postgres`, jobs off | accept | accept |
| `NEXT_PUBLIC_*` holds a connection string | reject | reject |
| `ALLOW_DATABASE_SEED` in production | reject | reject |
| `ALLOW_DATABASE_SEED` outside production | accept | accept |
| strict throws, non-strict warns | both | both |

No message in any case contained a password, host or URL.

### 0.6 One real validation gap, found and fixed

`DATABASE_URL` authenticating as **`outreach_worker` was silently accepted**.
The check only rejected *owner* roles, so the mirror-image misconfiguration went
straight through. It matters because `outreach_worker` is deliberately narrower
than `outreach_app` — no `DELETE` anywhere, no `RefreshToken`, no secret `User`
column — so a runtime on it starts cleanly and then fails deep inside
refresh-token rotation, which is far harder to diagnose than a refused startup.

`lib/config/databaseRoles.ts` now rejects it, with a message that names
variables and roles only. One focused test was added to
`tests/unit/database-roles.test.ts`, including an assertion that the new message
leaks no value. **No existing assertion was weakened, skipped or removed.** Unit
count 257 → 258.

### 0.7 Hosted advisors — still an open gate

Attempted **once**, for `security`, against project `pshgednlxgrrsbyqvagl`. The
Supabase connector returned `You do not have permission to perform this action`
— the same blanket denial recorded in §7. Not retried, and **not** claimed as a
pass. The manual catalog equivalents in §7 are from attempt 1 and are reported
separately; they are not the hosted-advisor result.

### 0.8 A second gap worth recording: the worker never uses its own connection

`WORKER_DATABASE_URL` is read by exactly one thing — the validation check in
`lib/config/databaseRoles.ts`. **No Prisma client is constructed from it.** Every
job in `lib/jobs/` (`lock.ts`, `reset-daily-limits.ts`, `send-campaigns.ts`,
`send-followups.ts`, `warmup-checker.ts`) imports the shared singleton in
`lib/db/client.ts`, which the datasource builds from `DATABASE_URL`.

So once `BACKGROUND_JOBS_ENABLED` becomes true, the worker would run as
**`outreach_app`**, not `outreach_worker`, and the narrower worker grant surface
would never be exercised. §4's table describes the intended design, not current
behaviour. Wiring a worker-scoped client is a **Phase 8B prerequisite**; it was
not done here because it is beyond a verification phase's scope and would change
runtime connection behaviour.

### 0.9 Static and unit results for this attempt

```
npm run typecheck → 0 errors
npm run lint      → 0 warnings, 0 errors
npm run test:unit → 258 tests, 258 pass, 0 fail
git diff --check  → clean (CRLF notices only, no whitespace errors)
```

No production build was run: no source change affects the build surface beyond
one validation branch already covered by typecheck and the unit suite.

### 0.10 Database preservation

**No connection was opened, so no before/after counts could be taken in this
attempt.** The expected values remain those recorded in §9 and §12 of attempt 1:
31 application tables, 15 enums, 2 applied migrations, every application table at
zero rows, 1 Auth user, 0 Storage objects, 5 extensions, 7 event triggers. These
are **unconfirmed as of 2026-09-12** — carried forward, not re-verified.

Because nothing connected, it follows directly that in this attempt no
application data was inserted, updated or deleted; no schema object was created,
altered or dropped; no role, grant, policy or migration changed; no applied
migration file was touched; and the migration ledger is untouched.

### 0.11 Remaining gates

**Phase 8A, to finish once the host is corrected:** authenticate all four
variables and confirm `current_user`; re-read role attributes after the `LOGIN`
grant; application-role positive reads and negative DDL, each denial on an
independent connection or savepoint so an aborted transaction (`25P02`) cannot be
mistaken for a pass; the worker-role grant surface including the `RefreshToken`
denial; live ledger and checksum re-confirmation; live RLS and browser-role
re-confirmation; before/after counts; hosted advisors.

**Phase 8B:** construct a worker-scoped Prisma client from `WORKER_DATABASE_URL`
(§0.8), then the guarded seed and the integration and concurrency work listed in
§8.

**Phase 8C:** the manual browser checklist in §11. Not started.

### 0.12 Safety confirmation for this attempt

- **No database connection of any kind was opened.**
- No `.env` value reached output. Only variable names, role names, ports, boolean
  classifications and the fact that a host is a placeholder were emitted — no
  password, host, DSN, API key, prefix, suffix, length or hash.
- `.env` was not modified, copied, committed or printed.
- No capability flag was changed.
- **No provider or email testing occurred.** No email was sent, and the Brevo,
  Resend and every other provider credential in `.env` was left unread.
- No worker, scheduler or cron was started.
- No seed ran. No application DML ran.
- No schema-changing Prisma command ran, and `migrate status` was not run either.
- No browser automation ran. No deployment. No Git push.
- Every fabricated test URL uses an unroutable `.invalid` host.
- **This application is not production-ready.** Phase 8A is incomplete.

---

## 1. The blocker, stated plainly

> **Superseded in part — see §0.** As of 2026-09-12 both roles *do* have
> `LOGIN`, and `DATABASE_URL` *is* configured for `outreach_app`. The blocker
> moved: it is now an unusable placeholder host on the two restricted URLs, so
> the runtime has still never connected as a restricted role. The rest of this
> section is the attempt-1 record.

The application still connects as **`postgres`** — the schema owner, which owns
every table and holds `BYPASSRLS`. Every row-level-security policy configured in
Phase 7 exists and **none of them currently applies to the runtime**.

`outreach_app` and `outreach_worker` exist with correct attributes but are
`NOLOGIN`, so nothing can authenticate as them. Giving them a password requires
a secret that:

- is not configured in this repository (`.env` defines `DATABASE_URL` and
  `DIRECT_URL`, both authenticating as `postgres`, and no `MIGRATION_*`,
  `WORKER_*` or `SEED_*` variant);
- must not be invented here, because the application could not be told about it
  without writing to `.env`, which is off-limits; and
- must not be pasted into a conversation.

So the correct outcome is to stop at this gate rather than fall back to the
owner connection, which is what the Phase 8A gate is for. §5 below is the
runbook that unblocks it.

What *was* delivered without credentials: the forward migration, and a startup
check that refuses to run the application as the owner once the configuration
exists.

---

## 2. Forward migration

| | |
| --- | --- |
| Name | `20260910090000_add_runtime_fk_indexes` |
| SHA-256 | `28184b74600cb96acf0c59fdc57ca702c4d498d3ee228cca13a7e7252b04aae2` |
| Applied | 2026-09-10 09:06:41 → 09:06:52 UTC |
| Ledger checksum | identical to the committed file |
| `applied_steps_count` | 1 |
| `rolled_back_at` | `NULL` |

`prisma migrate status` → **"Database schema is up to date!"** with 2 migrations
found and no failed migration. The baseline's checksum
(`4d7468fe…`) is unchanged; the baseline file was not touched.

The migration's executable statements are byte-identical to an offline
schema-to-schema `prisma migrate diff`. It was committed **before** being
applied, so the applied file is immutable.

### Indexes added, and the query that consumes each

Phase 7 reported ten foreign keys with no index whose leading column matches the
key. The list was re-derived from the catalog rather than trusted, and each was
traced through the application.

**The finding that decided it: none of those ten columns is used as a query
filter anywhere in the application.** The only consumer of any of them is the
referential action itself — the scan Postgres runs on the child table when a
parent row is deleted. So the question became: how large does the child table
get, and is the parent deletion actually reachable?

| Index | Consumer | Why it qualified |
| --- | --- | --- |
| `SendWorkItem(leadId, brandId)` | `SendWorkItem_leadId_brandId_fkey`, CASCADE from `Lead` | `DELETE /api/leads/[id]` is an exposed route and "deleting a lead stops pending work" is documented behaviour. `SendWorkItem` is the unbounded work queue. The clearest case, and the one Phase 7 singled out. |
| `EmailLog(actingUserId)` | `EmailLog_actingUserId_fkey`, SET NULL from `User` | `EmailLog` is the largest table in the schema. |
| `SenderDayUsage(userId, workspaceId)` | `SenderDayUsage_userId_workspaceId_fkey`, CASCADE from `User` | One row per user × sender × day — grows without bound. The unique key starts with `workspaceId` and cannot serve a user-first lookup. |
| `OutreachBatch(createdById, workspaceId)` | `OutreachBatch_createdById_workspaceId_fkey`, CASCADE from `User` | Grows with usage. |
| `LeadReply(recordedByUserId)` | `LeadReply_recordedByUserId_fkey`, SET NULL from `User` | Grows with every reply. |

The last four share a reason worth stating: `countUserHistory` in
`lib/db/users.ts` refuses to delete a member who still has history, but it
counts `sentById`, `lead.ownerId`, `batch.ownerId`, `activityLog.userId` and
`workItem.ownerId` — **not** `EmailLog.actingUserId`,
`SenderDayUsage.userId`, `OutreachBatch.createdById` or
`LeadReply.recordedByUserId`. A member who only ever acted on someone else's
behalf, or only recorded manual replies, is therefore still deletable, and each
of those actions would scan a table that grows without bound. These four indexes
cover precisely the deletion paths the guard leaves reachable.

Each index matches its foreign key's column list exactly, so the referential
check uses it directly, while the leading column still serves single-column
lookups.

### Indexes deliberately not added

Recorded here so the decision is not re-litigated later from an empty database's
zero usage statistics.

| Not indexed | Why |
| --- | --- |
| `User(defaultSenderAccountId)` | The child table is bounded by team size. Scanning a few dozen rows costs less than maintaining an index on every member write. |
| `LeadImportPreview(createdById, workspaceId)` | Self-purging via `purgeExpiredPreviews`, so it stays small, and it already carries `(workspaceId, createdById)` for its real query. |
| `Campaign(senderBrandId)`, `Campaign(templateBrandId)`, `OutreachBatch(senderBrandId)` | Nullable mirror columns under `NO ACTION`. Only scanned during a hard `DELETE` of a `Brand`, which `deleteBrand` already refuses unless the brand is completely empty. Three indexes maintained on every campaign and batch write, to speed up a rare admin operation, is a poor trade. |

Foreign keys without a leading-column index: **10 → 5**, exactly those five.

### `EmailUsage` — removed, on catalog evidence

The two indexes were compared field by field before deciding:

| | `_key` | `_idx` |
| --- | --- | --- |
| Access method | btree | btree |
| Columns | `(provider, "periodKey")` | `(provider, "periodKey")` |
| Operator classes | `text_ops, text_ops` | `text_ops, text_ops` |
| Predicate | none | none |
| Included columns | none | none |
| Unique | **yes** | no |

Identical in every respect that affects planning, differing only in uniqueness.
A unique btree offers every access path a non-unique btree on the same columns
offers, so the duplicate only cost a second write per insert and update. Both
consumers — `findUnique` and `upsert` in `lib/email/sendEmail.ts` — are served
by the unique index.

**`EmailUsage_provider_periodKey_idx` dropped. The UNIQUE index is retained**,
because it enforces one usage row per provider per period. The integrity
constraint was not touched. Verified after the migration: the unique index is
present, the redundant one is gone, and the duplicate-index advisor check now
returns no rows.

---

## 3. Role state

> **The `login` column is out of date — see §0.** The operator has since granted
> `LOGIN` to both restricted roles. That grant has **not** been re-read from
> `pg_roles`, because attempt 2 opened no connection; re-verifying every
> attribute after the grant is an outstanding Phase 8A item (§0.11).

Verified from `pg_roles` after the migration.

| Role | super | inherit | createrole | createdb | **login** | replication | bypassrls | owns tables |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `outreach_app` | no | no | no | no | **no** | no | no | 0 |
| `outreach_worker` | no | no | no | no | **no** | no | no | 0 |
| `postgres` (owner) | no | yes | yes | yes | yes | yes | **yes** | 31 |

Every attribute is already correct **except `LOGIN`**, which is the gate.

Additional boundaries confirmed:

- Neither runtime role owns any table — all 31 are owned by `postgres`.
- Neither can `CREATE` in `public`, so neither can change the schema.
- Neither has `USAGE` on `auth`, `storage` or `vault`.
- `anon`, `authenticated` and `PUBLIC` hold **zero** privileges on any table in
  `public` — unchanged from Phase 7.

---

## 4. Connection architecture (designed; not yet in force)

| Connection | Variable | Role | Purpose |
| --- | --- | --- | --- |
| Migration | `MIGRATION_DATABASE_URL` (or the existing `DIRECT_URL`) | `postgres` | DDL only. Session mode, port 5432. Never serves a request. |
| Runtime | `DATABASE_URL` | `outreach_app` | Full DML on application tables. No DDL, not the owner, subject to RLS. |
| Worker | `WORKER_DATABASE_URL` | `outreach_worker` | Narrower: no `DELETE` anywhere, no `RefreshToken`, no secret `User` column. Only needed once `BACKGROUND_JOBS_ENABLED=true`. |
| Seed | `SEED_DATABASE_URL` | privileged | Only behind the seed's two capability guards. |

**Reality at attempt 1: `DATABASE_URL` and `DIRECT_URL` both authenticated as
`postgres`.** The runtime was the owner.

**Reality as of 2026-09-12 (§0):** `DATABASE_URL` is configured for
`outreach_app` and `WORKER_DATABASE_URL` for `outreach_worker`, both on the
transaction pooler with `pgbouncer=true` — but both carry a placeholder host, so
neither has ever connected. The worker row below also remains aspirational for a
second reason: nothing builds a client from `WORKER_DATABASE_URL` at all (§0.8).

### Supabase connectivity, verified against current documentation

- Custom Postgres roles **can** connect through the shared Supavisor pooler.
  The username format is `[ROLE].[PROJECT-REF]` — so
  `outreach_app.pshgednlxgrrsbyqvagl`. Direct connections use the bare role
  name.
- Session mode (port 5432) is documented for server-based deployments and is
  required for migrations, `pg_dump`, backup/restore and replication.
- Transaction mode (port 6543) is documented for serverless, and Prisma must
  append `pgbouncer=true` there to disable prepared statements.

`lib/config/databaseRoles.ts` parses both username forms, so the startup check
works on either connection path.

### The startup check

`validateEnv` now calls `assertSafeDatabaseRoles` before its missing-variable
list, because connecting as the owner is worse than a missing variable: it
starts successfully and silently makes every policy inert. It refuses, in
production, when:

- `DATABASE_URL` authenticates as `postgres` or `supabase_admin`;
- `DATABASE_URL` is missing or unparseable;
- the worker connection is the owner while `BACKGROUND_JOBS_ENABLED=true`;
- any `NEXT_PUBLIC_*` variable contains a connection string (Next.js inlines
  those into the browser bundle);
- `ALLOW_DATABASE_SEED=true` in production.

Outside production it warns instead, so a developer pointed at a local Postgres
is told once rather than blocked. **No message it produces contains a URL, host
or password**; two unit tests assert that directly.

---

## 5. Runbook to unblock — for the operator, not for this session

Run steps 1–2 yourself from a secure session. Nothing here should be pasted into
a conversation, committed, or sent to anyone.

**1. Generate two strong passwords** with a password manager (16+ characters).
Do not reuse the `postgres` password.

**2. In the Supabase SQL editor, grant LOGIN** — substituting your own values:

```sql
-- Run once, from the SQL editor. Never commit this with real values.
ALTER ROLE outreach_app    WITH LOGIN PASSWORD '<generated-app-password>';
ALTER ROLE outreach_worker WITH LOGIN PASSWORD '<generated-worker-password>';
```

This is deliberately **not** a committed executable file: a placeholder in
version-controlled SQL is one careless edit away from becoming a real credential
in Git.

**3. Add to `.env`** (server-only; never `NEXT_PUBLIC_*`):

```
# Runtime — restricted role, transaction mode. pgbouncer=true is required
# because Prisma must not use prepared statements through the transaction pooler.
DATABASE_URL="postgresql://outreach_app.pshgednlxgrrsbyqvagl:<app-password>@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres?pgbouncer=true"

# Migrations — owner, session mode. This is the current DIRECT_URL value.
MIGRATION_DATABASE_URL="<the existing postgres session-mode URL>"
DIRECT_URL="<the existing postgres session-mode URL>"

# Worker — only needed when BACKGROUND_JOBS_ENABLED becomes true.
WORKER_DATABASE_URL="postgresql://outreach_worker.pshgednlxgrrsbyqvagl:<worker-password>@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres?pgbouncer=true"

# Seed — privileged, used only behind the seed's two guards.
SEED_DATABASE_URL="<the existing postgres session-mode URL>"
```

Percent-encode any special characters in a password.

Every one of those four variables is now a **real consumer**, not a name
reserved for later:

| Variable | What actually reads it |
| --- | --- |
| `DATABASE_URL` | `prisma/schema.prisma` datasource; role-checked at startup by `lib/config/databaseRoles.ts` |
| `MIGRATION_DATABASE_URL` | `scripts/with-migration-url.cjs`, which every `npm run db:*` script runs through. It supplies `DIRECT_URL` to the Prisma child process and **refuses to run DDL as `outreach_app` or `outreach_worker`** |
| `WORKER_DATABASE_URL` | `databaseRoles.ts`, which refuses an owner worker connection once `BACKGROUND_JOBS_ENABLED` is true |
| `SEED_DATABASE_URL` | `prisma/seed.ts`, which builds its client from it and logs only the chosen **variable name** |

`DIRECT_URL` is retained because Prisma's `directUrl` reads it and that contract
is fixed. Setting `MIGRATION_DATABASE_URL` overrides it for migration commands;
leaving `MIGRATION_DATABASE_URL` unset keeps the old behaviour working.

**Also delete two obsolete variables from `.env`** if present: `JWT_SECRET`
(superseded by the access/refresh split) and `SENDGRID_API_KEY` (SendGrid was
never integrated). Both have zero consumers.

**4. Then re-run Phase 8A/8B.** The remaining work is: confirm each role
authenticates, confirm the runtime is no longer the owner, verify policy
behaviour under the real runtime role, run the guarded seed, and run the
integration and concurrency suites.

---

## 6. RLS and backend authorization — where the boundary really is

Worth being exact about, because it is easy to overstate.

`outreach_app` is **one database role shared by every application user**. Its
policy is `USING (true)` on every application table. So RLS here is **not**
per-user isolation and cannot become it while the application authenticates its
own users with its own JWTs — `auth.uid()` is null in every session the
application opens, and Phase 7 deliberately wrote no `auth.uid()` policy.

What each layer actually does:

| Layer | Protects against |
| --- | --- |
| **Grants** | The browser-facing roles reaching application data at all. `anon` and `authenticated` hold nothing, so the Data API returns nothing. |
| **RLS** | A restored or mistaken grant. A role with no matching policy sees no rows whatever its grants say. Also confines the worker to its own tables. |
| **Backend authorization** | **Per-user isolation.** Workspace, brand, membership and owner scoping is enforced entirely in `lib/server/brandAccess.ts` and the composite foreign keys — *not* by RLS. |

**Per-user isolation depends on the backend, and will continue to, even after
`outreach_app` is in use.** Moving the runtime off the owner does not add
per-user isolation; what it adds is that a bug or injection cannot escalate past
the role's grants, and that the policies stop being inert.

---

## 7. Advisors

**Supabase's hosted security and performance advisors could not be run.** The
Supabase connector returns `You do not have permission to perform this action`
for every operation, `get_advisors` included. This is an access limitation of
this session. It is **not** claimed as a pass, and it remains an open gate.

The advisor rule set was reproduced manually against the catalog after the
migration. All checks return no rows:

| Rule | Result |
| --- | --- |
| `rls_disabled_in_public` | no rows |
| RLS enabled with no policy | no rows |
| `security_definer_view` | no rows |
| `function_search_path_mutable` | no rows |
| `extension_in_public` | no rows |
| Grants to `anon` / `authenticated` / `PUBLIC` | no rows |
| Application tables in the Realtime publication | no rows |
| `multiple_permissive_policies` | no rows |
| `auth_rls_initplan` | no rows |
| Duplicate indexes | no rows — **the Phase 7 finding is now resolved** |

No index was removed on the grounds that a newly created database reports it
unused. The one removal was justified by catalog equality, not statistics.

---

## 8. What Phase 8B would have covered

Not run. Gated behind Phase 8A by design, and the gate did not pass.

The seed has **not** executed: all 31 application tables hold zero rows, and the
only rows anywhere in `public` are the two `_prisma_migrations` entries. Neither
`ALLOW_DATABASE_SEED` nor `DATABASE_OPERATIONS_ENABLED` was ever set.

Still to do, in order:

1. Guarded seed, then immediately unset the seed guard.
2. Brand, membership and owner-privacy verification against real data.
3. Lead uniqueness and import brand-binding against real constraints.
4. Campaign integrity, approval invalidation, archived-brand refusal.
5. Reply attribution and workspace-wide suppression.
6. Notification and activity visibility.
7. Real concurrency, on multiple genuine connections: quota reservation,
   work-item claiming and lease recovery, import confirmation, webhook
   deduplication, password-reset versus refresh races, approval and dispatch.

The Phase 6B unit suite covers these paths against in-memory fakes that run
transactions inline. **That is not concurrency evidence**, and Phase 8B exists
precisely to replace it with the real thing.

---

## 9. Verification results

```
npm run typecheck    → 0 errors
npm run lint         → 0 warnings, 0 errors
npm run test:unit    → 257 tests, 257 pass, 0 fail
git diff --check     → clean
prisma migrate status→ 2 migrations, schema up to date, none failed
```

The unit count moved 248 → 257. The nine additions are all in
`tests/unit/database-roles.test.ts`, covering the new startup check: role
parsing for both username forms, owner detection, the missing-URL case, the
worker check being conditional on background jobs, `NEXT_PUBLIC_*` exposure,
production seeding, the throw-versus-warn split, and two assertions that no
message leaks a password or host. No existing assertion was weakened, skipped or
suppressed.

### Platform preservation

| | Before | After |
| --- | --- | --- |
| Auth users | 1 | **1** |
| Storage objects | 0 | 0 |
| Extensions | 5 | 5 |
| Event triggers | 7 | 7 |
| Job locks | 0 | 0 |
| Browser-role table grants | 0 | 0 |

---

## 10. Known limitations

1. **The runtime has still never connected as a restricted role.** RLS is
   configured but has never been exercised by the application. This is the
   headline item. As of 2026-09-12 the cause is an unusable placeholder host on
   `DATABASE_URL` and `WORKER_DATABASE_URL` rather than a missing credential —
   see §0.1, and §0.3 for the one-field fix.
2. **Hosted advisors unavailable** in this session — still denied on a second
   attempt (§0.7).
3. **No real concurrency evidence** exists yet for quota reservation, work-item
   claiming, import confirmation, webhook deduplication or the session-revocation
   race.
4. **Five foreign keys remain without a leading-column index**, deliberately and
   with reasons recorded in §2. Revisit if user deletion or brand hard-deletion
   is ever exposed as a routine operation.
5. **`countUserHistory` does not count four of the User-parent relations**
   (§2). The new indexes make those deletions cheap rather than safe — whether
   they *should* be permitted is a separate product question.
6. **The application has never connected to this schema.** Prisma Client
   generation against it, the capability flags, and any real query path are all
   still untested.
7. **`WORKER_DATABASE_URL` opens no connection.** It is validated, but no Prisma
   client is constructed from it, so once background jobs are enabled the worker
   would run as `outreach_app` and the narrower worker grant surface would never
   be exercised (§0.8). A Phase 8B prerequisite.

---

## 11. Phase 8C — manual browser checklist

Not started, and out of scope for this phase. It needs a running app against a
seeded database, so it follows Phase 8B.

1. Sign in as the admin: the brand selector offers *All Brands* plus all three.
2. Switch brands and confirm leads, campaigns, batches, replies and email
   history all change together, with nothing from another brand surviving.
3. Sign in as the Tetragenuis-only member: only Tetragenuis is offered, and
   another member's Tetragenuis leads are not visible.
4. Edit the URL to an unassigned brand id → 404, no data.
5. Sign in as a member with no assignments → "no brand access assigned".
6. Create, archive and restore a brand; confirm history still renders and that
   New Campaign / New Lead / Import refuse an archived brand.
7. Assign and remove a member; confirm removal hides the brand while an admin
   can still see the member's records.
8. Create a campaign: only same-brand senders, templates and leads are offered.
9. Approve a campaign, make a brand-affecting edit, confirm approval is
   invalidated.
10. Confirm the Campaigns table shows the Brand column, and that a remembered
    selection survives a reload but is cleared when access is revoked.
11. Confirm the light theme, overlay behaviour and accessibility corrections
    from Phase 6B still hold.

---

## 12. Confirmation

- The seed did **not** run. All 31 application tables hold zero rows.
- No email provider was contacted and no email was sent.
- No worker or cron was started. `BACKGROUND_JOBS_ENABLED` was never set.
- No browser automation ran.
- No deployment occurred.
- No Git push occurred.
- The applied baseline migration was not modified.
- `prisma db push`, `migrate dev`, `migrate reset` and `migrate resolve` were
  not used.
- No Supabase Auth user was created, modified or deleted.
- No Storage, Vault, extension or platform object was altered.
- No credential appears in any command, log, document or commit, and no `.env`
  value was read or printed — only variable *names* were listed.
