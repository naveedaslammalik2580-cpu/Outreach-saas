# Phase 8 — runtime hardening and database integration

**Phase 8A: PARTIAL. Phase 8B: BLOCKED, not started.**

The forward index migration is applied and verified. The half of Phase 8A that
depends on restricted-role credentials could not be completed, because no
credential for `outreach_app` or `outreach_worker` exists and this phase may not
invent one. Phase 8B is gated behind that, so the seed was **not** run.

This document is not a claim that runtime access is hardened. It records what
was done, what is still open, and exactly what has to happen to unblock it.

| | |
| --- | --- |
| Starting commit | `316edce` |
| Commit 1 (pre-apply) | `8c13abb` — `perf: add runtime database indexes` |
| Commit 2 (this document) | see §12 |
| Target project | `pshgednlxgrrsbyqvagl` — PostgreSQL 17.6, `ap-southeast-2` |

---

## 1. The blocker, stated plainly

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

**Current reality: `DATABASE_URL` and `DIRECT_URL` both authenticate as
`postgres`.** The runtime is the owner.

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

1. **The runtime is still the schema owner.** RLS is configured but inert for
   the application. This is the headline item.
2. **Hosted advisors unavailable** in this session.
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
