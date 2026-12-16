# Phase 7 — applying and verifying the database baseline

The obsolete empty application schema was removed, the authoritative Prisma
baseline was applied, and scoped Supabase security was configured against the
live project. Everything below was observed, not assumed.

**Database baseline applied and structurally verified.** That is a statement
about schema, constraints and privileges. It is not a statement that the
application works end to end: nothing connected to the app runtime, no seed ran,
and no browser test was performed. Those are Phase 8.

---

## 1. What was done, and when

| | UTC | Result |
| --- | --- | --- |
| Read-only inventory | 2026-09-10 08:0x | 22 tables, all empty; both ledgers empty |
| Reset | 08:12:51 → 08:12:56 | success |
| `prisma migrate deploy` | 08:13:47 → 08:14:00 | success (ledger `finished_at` 08:13:59.386Z) |
| Security, attempt 1 | 08:15:02 → 08:15:08 | **failed** — P1001, could not reach server; nothing applied |
| Security, attempt 2 | 08:16:04 → 08:16:10 | **failed** — `ALTER ROLE` needs superuser; transaction rolled back |
| Security, attempt 3 | 08:17:29 → 08:17:34 | success |
| Structural verification | after | all gates pass |

Target project: **`outreach saas`**, ref **`pshgednlxgrrsbyqvagl`**, region
`ap-southeast-2` (Sydney), PostgreSQL **17.6**.

Starting Git commit: **`668d382`**.

### How the target was proven

The migration connection is `DIRECT_URL` — session mode, port 5432, not the
pgbouncer runtime URL. Before anything destructive ran, the URL was parsed and
only structural facts were reported: the project ref appears in the **username**
(`postgres.<ref>`, which is how the Supabase pooler routes to a tenant), the
host resolves under `pooler.supabase.com`, the port is 5432 and the database is
`postgres`. No connection string, password or host was printed, and none was
placed on a command line.

---

## 2. Pre-reset inventory

The `public` schema held the **pre-Phase-5 schema**: 21 application tables plus
`_prisma_migrations`.

| Check | Result |
| --- | --- |
| Exact row count, every one of the 22 tables | **0** |
| `_prisma_migrations` rows | **0** |
| Supabase CLI ledger (`supabase_migrations`) | schema does not exist |
| `Brand` / `BrandMembership` / `SendWorkItem` | absent → **baseline never applied** |
| Enums in `public` | 7 (the pre-Phase-5 set) |
| Views / materialized views | none |
| User triggers on public tables | none |
| RLS policies | none |
| Foreign keys into `public` from outside | none |
| Non-`public` dependants | `pg_toast` only (internal, dropped with its parent) |
| Sequences in `public` | none |
| Realtime publication members | none |
| Auth users | **1** (preserved, in the `auth` schema — outside reset scope) |
| Storage buckets / objects | 0 / 0 |
| Extensions | 5 — `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault`, `uuid-ossp` |
| Objects in `public` outside the reset allowlist | none |

Every precondition passed, so the reset was authorized to run.

### The event trigger that changed the plan

Inventory found an event trigger **`ensure_rls`** (`ddl_command_end`, owned by
`postgres`) that calls `public.rls_auto_enable()`. That function is why all 22
old tables already had RLS enabled.

It also means **dropping the function would break every future `CREATE TABLE`**
in this database — the baseline migration included. The committed reset script
correctly leaves all functions alone; the Phase 6 note that said the function
"is dropped" was written before anyone had looked at the live database, and has
been corrected in `PHASE_6_DATABASE_BASELINE.md`.

`rls_auto_enable` was confirmed **application-created**: owned by no extension,
present in no Supabase-provisioned schema.

---

## 3. Reset

```
prisma db execute --file docs/archive/phase7-sql/01_reset_application_objects.sql --schema <scratch datasource on DIRECT_URL>
```

SHA-256 `7915a4f5bc8d17a656f684b1a0617613a21d6463e8cb2333cf35cf9a004f4da3`
(unchanged from the committed file).

The script names every object it drops, uses `RESTRICT` throughout, and opens
with a guard that takes an `ACCESS EXCLUSIVE` lock and counts rows in each named
table — raising inside the transaction if any is non-empty. There is no
`DROP SCHEMA`, no `CASCADE`, no function drop, and no reference to `auth`,
`storage`, `vault`, `realtime`, `extensions` or any Supabase-managed object.

### Verified immediately afterwards

| Check | Result |
| --- | --- |
| Tables in `public` | **0** |
| Enums in `public` | **0** |
| `_prisma_migrations` | absent |
| Auth users | **1** — unchanged |
| Storage buckets / objects | 0 / 0 — unchanged |
| Extensions | 5 — unchanged |
| Event triggers | all 7 intact, including the 6 owned by `supabase_admin` |
| `rls_auto_enable` | still present, deliberately |
| `auth` / `storage` / `vault` / `extensions` schemas | all present |

---

## 4. Baseline

```
npx prisma migrate deploy
```

Applied `20260909120000_baseline_empty_application_schema`.

The committed file's SHA-256 is
`4d7468fefa5fe0a2862229b48fd32ef827efabb668c1f86c5a7b19cb8c4cd070`, and the
value Prisma recorded in `_prisma_migrations.checksum` is **the same string**.
What is in the database is exactly what is in Git. The file was not modified
before, during or after deployment (`git diff HEAD -- prisma/migrations/` is
empty).

| Ledger field | Value |
| --- | --- |
| `migration_name` | `20260909120000_baseline_empty_application_schema` — matches the committed directory |
| `applied_steps_count` | 1 |
| `finished_at` | 2026-09-10 08:13:59.386971+00 |
| `rolled_back_at` | `NULL` |
| Rows in ledger | exactly 1 |

`prisma migrate status` → **"Database schema is up to date!"** No failed
migration, nothing pending, no drift reported.

---

## 5. Security configuration

```
prisma db execute --file docs/archive/phase7-sql/02_supabase_security.sql --schema <scratch datasource on DIRECT_URL>
```

SHA-256 as applied:
`20af668ce2757a9c5391bbbb3dc1636ba5d2297b33b49435ae77f2fde3de64bc`.

### Two corrections were needed before it would apply

Both were made **before** the script was applied — nothing was patched after the
fact, and the already-applied baseline was not touched.

**1. `ALTER ROLE … NOSUPERUSER NOBYPASSRLS` is impossible on Supabase.**
Attempt 2 failed with *"permission denied to alter role — only roles with the
SUPERUSER attribute may alter roles with the SUPERUSER attribute"*. Supabase's
`postgres` is deliberately **not** a superuser, and PostgreSQL requires
superuser to change the SUPERUSER or BYPASSRLS attribute of any role — even to
remove one the role never had. The whole transaction aborted; nothing was
applied.

The two defensive `ALTER ROLE` statements were replaced with an **assertion**
that raises if either runtime role holds `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`
or `CREATEDB`. `CREATE ROLE` already establishes the correct attributes, so
checking the result is strictly stronger than re-asserting it: a privilege
granted by hand later now stops the script instead of being silently overwritten.

**2. The revoke on `rls_auto_enable` was missing.** Phase 6 documented that the
security file would carry a `REVOKE ALL … FROM PUBLIC, anon, authenticated`
block for it, and `03_verify.sql` asserts that no `public` function is
executable by a browser-facing role — but the block had been lost when the
script was narrowed in Phase 6B. It was added, scoped by name and skipping
anything an extension owns.

The function is **not** dropped, for the reason in §2.

### What is now in force

| Guarantee | Verified how |
| --- | --- |
| `anon` and `authenticated` hold **no privilege on any table in `public`** | `has_table_privilege` across every role × table × privilege → no rows |
| RLS enabled on all 31 application tables | catalog check → no table without it |
| Every RLS table has a policy | no "RLS on but no policy" rows |
| Policies name only `outreach_app` / `outreach_worker` | `pg_policies` |
| No `auth.uid()` in any policy | none found — correct, the app issues its own JWTs |
| No `FORCE ROW LEVEL SECURITY` | so the migration owner can still recover a table |
| No role holds `BYPASSRLS` among the runtime roles | `pg_roles` → no rows |
| `outreach_app` has full DML on all 31 tables | 124 grants = 31 × 4, and no missing privilege |
| `outreach_worker` can `DELETE` **nothing**, anywhere | no rows |
| `outreach_worker` cannot read `RefreshToken` or `LeadImportPreview` | no rows |
| `outreach_worker` reads only non-secret `User` columns | `passwordHash`, `resetToken`, `verifyToken`, `sessionVersion` all **false** |
| `rls_auto_enable` execute privileges | now `postgres`, `service_role` only — `PUBLIC`, `anon`, `authenticated` removed |
| Both runtime roles are `NOLOGIN` | no password is set; that is a separate out-of-band step |
| No Supabase-managed schema, extension or event trigger altered | inventory compared before and after |

No password, token or key appears in any committed file.

---

## 6. Final schema

| Object | Count |
| --- | --- |
| Application tables | **31** (`_prisma_migrations` excluded) |
| Enums | **15** |
| Explicitly created indexes | **174** |
| — non-unique | 141 |
| — unique | 33 |
| Foreign keys | **85** |
| CHECK constraints | **45** |
| Primary keys | 31 |

### On the index count

A raw `pg_index` count reports **64** unique indexes and **205** total, not 33
and 174. The difference is exactly **31** — one automatic primary-key-backing
index per table. Both bases were measured and reconciled rather than assumed:

```
unique, excluding primary keys : 33   = CREATE UNIQUE INDEX statements in migration.sql
non-unique                     : 141  = CREATE INDEX statements
total, excluding primary keys  : 174
primary-key-backed             : 31
```

The documented figures count **explicitly created** indexes. The live database
matches the committed migration statement for statement.

---

## 7. Brand and tenant integrity

Verified structurally, then demonstrated with transactional tests (§8).

- `Brand` and `BrandMembership` exist.
- `Brand_workspaceId_slug_key` — one slug per workspace.
- `BrandMembership_brandId_userId_key` — one grant per member per brand.
- `BrandMembership` carries composite keys to **both** `Brand(id, workspaceId)`
  and `User(id, workspaceId)`, so a cross-workspace assignment is impossible.
- `Lead_workspaceId_brandId_ownerId_normalizedEmail_key` — the four-part rule.
- Brand-carrying composite foreign keys present on `CampaignLead`,
  `BatchRecipient`, `BatchRecipientStep`, `EmailLog`, `LeadReply`, `FollowUp`
  and `SendWorkItem`.
- `Campaign_sender_brand_consistent`, `Campaign_template_brand_consistent`,
  `OutreachBatch_sender_brand_consistent` — the mirror-column CHECKs.
- `Brand_name_trimmed_present`, `Brand_slug_normalized`.
- `EmailLog.providerMessageId` is indexed but **not** unique — a provider
  message id is unique within one provider at best.
- `EmailSuppression` unique key remains `(workspaceId, email)` — workspace-wide,
  never narrowed by brand.
- All four formerly unindexed foreign keys now have covering indexes:
  `Campaign_senderAccountId_idx`, `Campaign_templateId_idx`,
  `FollowUp_sequenceId_idx`, `LeadReply_leadId_idx`.

---

## 8. Transactional smoke tests

Every test ran inside a transaction that was **always rolled back** by throwing
a sentinel, with each assertion isolated in its own `SAVEPOINT`. All addresses
use the reserved `.invalid` TLD (RFC 6761), which can never resolve or be
mailed. The preserved Auth user was never referenced.

> The savepoints matter. A first version without them produced false passes:
> once one statement violates a constraint, PostgreSQL aborts the transaction
> and every later statement fails with `25P02` — which looks like a rejection
> but tests nothing. The harness now fails loudly on `25P02`.

**24 assertions, 24 passed.**

| Test | Result |
| --- | --- |
| Same email under a **different brand** | accepted |
| Same email under a **different owner** | accepted |
| Same workspace + brand + owner + email | rejected `23505` |
| Duplicate brand membership | rejected `23505` |
| Membership naming another workspace's brand | rejected `23503 BrandMembership_brandId_workspaceId_fkey` |
| Membership naming another workspace's user | rejected `23503 BrandMembership_userId_workspaceId_fkey` |
| Campaign using another brand's **sender** | rejected `23503 Campaign_senderAccountId_senderBrandId_fkey` |
| Campaign using another brand's **template** | rejected `23503 Campaign_templateId_templateBrandId_fkey` |
| Sender brand mirror ≠ `brandId` | rejected `23514 Campaign_sender_brand_consistent` |
| Campaign enrolling another brand's lead | rejected `23503 CampaignLead_leadId_brandId_fkey` |
| Batch recipient from another brand | rejected `23503 BatchRecipient_batchId_brandId_fkey` |
| Negative campaign counter | rejected `23514 Campaign_counters_nonnegative` |
| Negative retry attempt number | rejected `23514 EmailRetry_attemptNumber_positive` |
| `UNCERTAIN` outcome with no `uncertainAt` | rejected `23514 EmailLog_uncertain_consistent` |
| `UNCERTAIN` outcome **with** `uncertainAt` | accepted |
| `approvedAt` without `approvedById` | rejected `23514 OutreachBatch_approval_paired` |
| Empty `normalizedEmail` | rejected `23514 Lead_normalizedEmail_present` |
| Untrimmed `normalizedEmail` | rejected `23514 Lead_normalizedEmail_present` |
| Valid minimal rows for every fixture | accepted |

**After rollback, every one of the 31 application tables holds 0 rows.** The
only row anywhere in `public` is the single `_prisma_migrations` entry.

### Why role tests do not use `SET ROLE`

`SET LOCAL ROLE outreach_app` is refused with `42501 permission denied to set
role`. The cause was traced to `pg_auth_members`: PostgreSQL 16+ grants a
`CREATEROLE` creator membership with `admin_option = true` but
**`set_option = false`**, and Supabase's `postgres` is not a superuser.

That is a property of the platform, not a defect — and arguably a good one: the
migration role cannot silently assume a runtime role. Role privileges were
therefore verified with `has_table_privilege` and `has_column_privilege`, the
catalog functions the planner itself consults, which answer authoritatively for
any role without switching to it. Results are in §5.

---

## 9. Advisors

**Supabase's hosted security and performance advisors could not be run.** The
Supabase connector returns `You do not have permission to perform this action`
for every operation, including `get_advisors`. This is an access limitation of
this session, not a finding about the database, and it is **not** claimed as a
pass.

The advisor rule set was reproduced manually against the catalog instead:

| Rule | Severity | Result |
| --- | --- | --- |
| `rls_disabled_in_public` | ERROR | no rows — every application table has RLS |
| RLS enabled with no policy | WARN | no rows |
| `security_definer_view` | ERROR | no rows — there are no views |
| `function_search_path_mutable` | WARN | no rows — `rls_auto_enable` sets `search_path = pg_catalog` |
| `extension_in_public` | WARN | no rows — all extensions live in `extensions` / `vault` / `pg_catalog` |
| Grants to `anon` / `authenticated` / `PUBLIC` in `public` | ERROR | no rows |
| Application tables in the Realtime publication | WARN | no rows |
| `multiple_permissive_policies` | WARN | no rows |
| `auth_rls_initplan` | WARN | no rows — no policy calls `auth.*` |
| Duplicate indexes | INFO | **1 finding** — see below |
| Unindexed foreign keys | INFO | **10 findings** — see below |

Running the hosted advisors remains a Phase 8 item, and should be done from a
session that has Supabase project access.

### Deferred: foreign keys with no index on their leading column

`03_verify.sql` flags 36 foreign keys whose exact column list is not the leading
prefix of some index. Most are composite keys whose **first** column is indexed,
which is enough for PostgreSQL to find candidate child rows and recheck the
rest. Narrowing the check to keys with *no* index on the leading column leaves
**10**:

```
Campaign_senderBrandId_fkey              (senderBrandId)
Campaign_templateBrandId_fkey            (templateBrandId)
OutreachBatch_senderBrandId_fkey         (senderBrandId)
EmailLog_actingUserId_fkey               (actingUserId)
LeadReply_recordedByUserId_fkey          (recordedByUserId)
User_defaultSenderAccountId_fkey         (defaultSenderAccountId)
LeadImportPreview_createdById_…_fkey     (createdById)
OutreachBatch_createdById_…_fkey         (createdById)
SenderDayUsage_userId_workspaceId_fkey   (userId)
SendWorkItem_leadId_brandId_fkey         (leadId)
```

The last one is the most substantive: deleting a lead cascades to
`SendWorkItem` through it, so on a large queue that cascade would scan the
table. The rest guard deletions that are already blocked or rare — a brand with
records cannot be deleted, and removing a user is refused while history exists.

**Not fixed in Phase 7**, because the fix is a schema change and the baseline
has been applied. Rewriting an applied migration is not permitted; this belongs
in a separate, separately reviewed forward migration in Phase 8.

> **Resolved in Phase 8A, in part.** `20260910090000_add_runtime_fk_indexes`
> indexed five of the ten: `SendWorkItem`, `EmailLog.actingUserId`,
> `SenderDayUsage.userId`, `OutreachBatch.createdById` and
> `LeadReply.recordedByUserId`. The other five were traced and deliberately left
> — see §2 of [PHASE_8_RUNTIME_AND_INTEGRATION.md](PHASE_8_RUNTIME_AND_INTEGRATION.md).

### Deferred: duplicate index on `EmailUsage`

`EmailUsage` declares both `@@unique([provider, periodKey])` and
`@@index([provider, periodKey])`. The unique index already serves the lookup, so
the plain one is redundant and costs an extra write per row. Pre-existing since
before Phase 6. Same reasoning: a forward migration in Phase 8, not a rewrite of
the applied baseline.

> **Resolved in Phase 8A.** The catalog confirmed the two identical in every
> respect that affects planning, differing only in uniqueness, so the
> non-unique duplicate was dropped and the UNIQUE constraint retained.

*(No index was removed on the grounds that an empty database reports it unused.)*

---

## 10. Application checks

```
npm run typecheck   → 0 errors
npm run lint        → 0 warnings, 0 errors
npm run test:unit   → 248 tests, 248 pass, 0 fail
git diff --check    → clean
```

Reproduced in this phase, not carried over from Phase 6B.

Provider, worker, email, seed and external-diagnostic controls stayed disabled
throughout. `.env` defines none of the five capability flags, and the controls
in `lib/safety/controls.ts` are fail-closed — a missing value is disabled — so
every capability was off for the whole phase.

---

## 11. Commands used

Secrets removed. `<scratch>` is a temporary datasource file containing
`url = env("DIRECT_URL")` and no credential; Prisma reads the value from `.env`
at run time, so no connection string ever appears on a command line.

```
node node_modules/prisma/build/index.js --version
node node_modules/prisma/build/index.js db execute --file docs/archive/phase7-sql/00_inventory.sql  --schema <scratch>
node node_modules/prisma/build/index.js db execute --file docs/archive/phase7-sql/01_reset_application_objects.sql --schema <scratch>
node node_modules/prisma/build/index.js migrate deploy
node node_modules/prisma/build/index.js migrate status
node node_modules/prisma/build/index.js db execute --file docs/archive/phase7-sql/02_supabase_security.sql --schema <scratch>
npm run typecheck && npm run lint && npm run test:unit
git diff --check
```

Read-only queries and the rollback-only smoke tests ran through a small Node
runner using `@prisma/client` against `DIRECT_URL`, loaded by `dotenv` inside the
process. It prints rows only, never the URL, and it filters any line resembling
a connection string out of error output.

---

## 12. Recovery notes

- **The reset is not reversible.** It ran once, against tables proven empty, and
  the data had already been removed by hand before this phase. There is nothing
  to restore.
- **The baseline is reproducible.** Part 1 of `migration.sql` is byte-identical
  to `prisma migrate diff --from-empty --to-schema-datamodel`, so the schema can
  be rebuilt from `prisma/schema.prisma` at any time.
- **To rebuild from scratch:** run the reset again (it will refuse if any table
  has rows), then `prisma migrate deploy`, then the security script. All three
  are idempotent in the sense that matters: the reset refuses non-empty tables,
  `migrate deploy` skips an already-applied migration, and the security script
  re-grants and re-creates policies without duplicating them.
- **Do not** use `prisma migrate resolve`, `db push`, `migrate dev` or
  `migrate reset` against this project. The ledger holds exactly one correct row
  and there is no failed migration to repair.
- If a schema change is needed, add a **new** migration. The baseline has been
  applied and must not be edited.

---

## 13. Phase 8 gates

Nothing below was done, and none of it should be inferred from this phase.

1. **Seed.** `prisma/seed.ts` has never run. It needs `ALLOW_DATABASE_SEED` and
   `DATABASE_OPERATIONS_ENABLED` both set to `true`.
2. **Runtime role passwords.** `outreach_app` and `outreach_worker` are
   `NOLOGIN`. Until a password is set out of band, the application keeps
   connecting as whatever `DATABASE_URL` names — currently `postgres`, which is
   the table owner and bypasses RLS. **Moving the runtime onto `outreach_app` is
   what makes the RLS layer load-bearing**, and it has not happened yet.
3. **Application connection test.** No part of the app has connected to this
   schema. Prisma Client generation, a real query path, and the capability flags
   are all untested against it.
4. **Hosted Supabase advisors.** Blocked by connector permissions this session.
5. **Forward migration** for the 10 unindexed foreign keys and the `EmailUsage`
   duplicate index — **done in Phase 8A**: five indexed, five deliberately not,
   duplicate removed.
6. **Real-database concurrency.** Quota reservation, work-item claiming under
   contention, and the atomic member-plus-membership write are still unproven
   against real concurrent load — the unit fakes run transactions inline.
7. **Browser testing.** The Phase 6B frontend has never been rendered against a
   real database.
8. **Email, workers, cron, deployment.** All still disabled.

---

## 14. Confirmation

- No seed ran.
- No email provider was contacted and no email was sent.
- No worker or cron was started.
- No deployment occurred.
- No Git push occurred.
- No Supabase Auth user was created, modified or deleted — the count was 1
  before and 1 after.
- No Storage, Vault, extension or platform-managed object was altered.
- No credential appears in any command, log, document or commit.
