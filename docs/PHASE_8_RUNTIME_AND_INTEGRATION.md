# Phase 8 — runtime hardening and database integration

**Phase 8A: COMPLETE. Phase 8B: not started.**

Three Phase 8A attempts are recorded here. Read **§0B first** — it is the current
state and the one that passes. §0 is the attempt that stopped at a placeholder
host; §1–§12 are the first attempt, preserved because the migration, the
index-selection reasoning and the catalog evidence in them are still accurate.

The forward index migration is applied and verified, and as of §0B **all four
connections authenticate as their intended roles: the runtime is no longer the
schema owner, and the row-level-security layer configured in Phase 7 is no longer
inert.** The restricted roles' permission boundaries were verified live, 61
assertions with no failures and no inconclusive results, and the database is
byte-for-byte unchanged.

Phase 8A passing does **not** make the worker runtime operational: nothing yet
builds a Prisma client from `WORKER_DATABASE_URL` (§0B.14). The seed was **not**
run, and Phase 8B has not started.

This document is not a claim that runtime access is hardened. It records what
was done, what is still open, and exactly what has to happen to unblock it.

| | |
| --- | --- |
| Starting commit (attempt 1) | `316edce` |
| Commit 1 (pre-apply) | `8c13abb` — `perf: add runtime database indexes` |
| Commit 2 (attempt 1 document) | `7d7b894` |
| Starting commit (attempt 2) | `ce497f9` — clean working tree |
| Attempt 2 date | 2026-09-12 — stopped at a placeholder host (§0) |
| Starting commit (attempt 3) | `3d98289` — clean working tree |
| Attempt 3 date | 2026-09-12 — live verification complete (§0B) |
| Target project | `pshgednlxgrrsbyqvagl` — PostgreSQL 17.6, `ap-southeast-2` |

---

## 0. Second Phase 8A attempt — 2026-09-12 — BLOCKED (superseded by §0B)

> **Resolved — see §0B.** The operator corrected the placeholder host and the
> live verification completed. This section is kept because its non-connecting
> results (migration separation, the runtime-validation matrix, and the
> validation gap fixed in §0.6) are still current, and because the stop itself
> is part of the record.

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

## 0B. Third Phase 8A attempt — 2026-09-12 — live verification COMPLETE

Starting commit `3d98289`, working tree clean. The operator replaced the
placeholder hostname in `DATABASE_URL` and `WORKER_DATABASE_URL` with the real
pooler host, which was the only thing §0 was blocked on.

**All four connections authenticate as their intended roles. The runtime is no
longer the schema owner.** That is the Phase 8A headline, and it is now evidence
rather than design.

Two genuine defects were found that block Phase 8B, neither of them fixed here
(§0B.7, §0B.8). Phase 8A itself passes.

### 0B.1 Sanitized configuration recheck

No value, host, password or DSN was emitted at any point.

| Check | `DATABASE_URL` | `WORKER_DATABASE_URL` | `DIRECT_URL` | `MIGRATION_DATABASE_URL` |
| --- | --- | --- | --- | --- |
| Role in username | `outreach_app` ✅ | `outreach_worker` ✅ | `postgres` ✅ | `postgres` ✅ |
| Project ref | `pshgednlxgrrsbyqvagl` ✅ | ✅ | ✅ | ✅ |
| Real pooler host, 4 labels | ✅ | ✅ | ✅ | ✅ |
| Placeholder token gone | ✅ | ✅ | n/a | n/a |
| `pgbouncer=true` | ✅ | ✅ | n/a | n/a |
| `sslmode=require` | ✅ | ✅ | n/a | n/a |
| Database `postgres` | ✅ | ✅ | ✅ | ✅ |
| Password distinct from the other two | ✅ | ✅ | ✅ | n/a |
| **Port** | **5432 ⚠** | **5432 ⚠** | 5432 ✅ | 5432 ✅ |

`.env` is ignored via `.gitignore:13` and untracked. No `NEXT_PUBLIC_*` variable
contains a connection string. All six capability flags remain `false` and none
was modified. `SEED_DATABASE_URL` is still absent, which is fine — the seed falls
back to `MIGRATION_DATABASE_URL` behind two guards.

**⚠ One deviation from the intended architecture.** Both restricted URLs are now
on port **5432 (session mode)**, not the documented **6543 (transaction mode)**.
`inet_server_port()` confirms 5432 server-side on all four connections. This does
not affect role identity or any permission result below — every test in this
section ran over those connections and is valid — but it is the wrong pooling
mode for the web runtime: in session mode each client holds a dedicated server
connection for its lifetime, so a serverless or multi-instance deployment
exhausts the pool far sooner than transaction mode would. `pgbouncer=true` is
also redundant at 5432.

**Operator action:** change the port on those two lines from `5432` to `6543`,
leaving everything else as it is. Not blocking Phase 8A; worth correcting before
any deployment.

### 0B.2 Connection identity — all four PASS

Queried with `SELECT current_user, session_user, current_database()` and nothing
else. No URL was placed in a command-line argument.

| Variable | Connected | `current_user` | `session_user` | Expected | Result |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | yes | `outreach_app` | `outreach_app` | `outreach_app` | **PASS** |
| `WORKER_DATABASE_URL` | yes | `outreach_worker` | `outreach_worker` | `outreach_worker` | **PASS** |
| `DIRECT_URL` | yes | `postgres` | `postgres` | `postgres` | **PASS** |
| `MIGRATION_DATABASE_URL` | yes | `postgres` | `postgres` | `postgres` | **PASS** |

Database `postgres`, PostgreSQL 17, correct project. Neither restricted URL
authenticates as `postgres`, and neither authenticates as the other.

### 0B.3 Role attributes — both restricted roles PASS

Read from `pg_roles` through the owner connection.

| Attribute | `outreach_app` | `outreach_worker` | Required |
| --- | --- | --- | --- |
| LOGIN | **true** | **true** | true ✅ |
| SUPERUSER | false | false | false ✅ |
| CREATEDB | false | false | false ✅ |
| CREATEROLE | false | false | false ✅ |
| REPLICATION | false | false | false ✅ |
| BYPASSRLS | false | false | false ✅ |
| INHERIT | false | false | — (extra hardening) |
| Connection limit / expiry | none / none | none / none | — |

For contrast, `postgres` holds CREATEDB, CREATEROLE, REPLICATION and
**BYPASSRLS** — which is exactly why the runtime had to move off it.

Additional boundaries, all verified from the catalog:

- **Owns no application tables:** 0 of 31 for both roles (all owned by `postgres`).
- **Owns no application sequences:** 0 for both roles.
- **Cannot create in `public`:** `has_schema_privilege(..., 'CREATE')` false for both.
- **No membership in any privileged role:** `pg_auth_members` returns zero rows
  for both, and `rolinherit` is false regardless.
- **No `USAGE` on `auth`, `storage`, `vault` or `extensions`** for either role.
  (`anon` and `authenticated` do hold stock Supabase `USAGE` on `auth` and
  `storage`, unchanged platform default, and hold **zero** table privileges
  anywhere in `public`.)
- **No access to `_prisma_migrations`:** SELECT, INSERT, UPDATE and DELETE all
  false for `outreach_app`, `outreach_worker`, `anon` and `authenticated`.

### 0B.4 Application-role permissions — 30/30 PASS

Method, because it determines whether the denials mean anything: every statement
ran in **auto-commit**, so no aborted transaction could exist, and after every
denial the session was probed with `SELECT 1`. A `25P02` would have been reported
as INCONCLUSIVE; **none occurred**. Each denial is therefore an independent
permission decision on a live session, not a cascade.

**Allowed — the real backend read surface, against empty tables (no DML):**

| Read | Result |
| --- | --- |
| Connects, resolves identity and the application schema | allowed |
| `User` login lookup, including `passwordHash`, `sessionVersion` | allowed |
| `RefreshToken` (session rotation) | allowed |
| `Workspace` / `Brand` / `BrandMembership` | allowed |
| `Lead` / `Campaign` / `OutreachBatch` | allowed |
| `EmailLog` / `SendWorkItem` / `Notification` | allowed |
| `LeadImportPreview` | allowed |
| Join across brand-scoped tables | allowed |

Grants held: SELECT, INSERT, UPDATE, DELETE on all 31 application tables — and
`is_grantable = NO` on every one of them.

**Denied — all `sqlstate=42501`, session live after each:**

`CREATE TABLE` · `CREATE SCHEMA` · `ALTER TABLE ADD COLUMN` · `DROP TABLE` ·
`TRUNCATE` · `CREATE INDEX` · `ALTER ROLE` (self) · `ALTER ROLE` (the other
restricted role) · `CREATE ROLE` · `CREATE POLICY` ·
`ALTER TABLE … DISABLE ROW LEVEL SECURITY` · read `auth.users` ·
read `storage.objects` · read `vault.decrypted_secrets` ·
read / INSERT / UPDATE / DELETE `_prisma_migrations`.

No successful application DML was performed.

### 0B.5 A methodology correction worth recording

The first run of this matrix reported that `outreach_app` could `GRANT` and
`REVOKE`. **That was a faulty assertion, not a privilege escalation.**

PostgreSQL does not raise an error when a role lacking `GRANT OPTION` issues
`GRANT` or `REVOKE`. It emits a *warning* — "no privileges were granted" — and
changes nothing. So "the statement did not throw" proves nothing either way.

The assertion was rewritten to read the catalog back through an **independent
owner connection** and compare a hash of the entire `role_table_grants` surface.
Five escalation attempts were made:

| Attempt | Surface after |
| --- | --- |
| app: `GRANT SELECT ON "Lead" TO anon` | **unchanged** (warning, granted nothing) |
| app: `GRANT ALL ON "Lead" TO authenticated` | **unchanged** (warning) |
| app: `REVOKE SELECT ON "Lead" FROM outreach_worker` | **unchanged** (warning) |
| worker: `GRANT SELECT ON "RefreshToken" TO outreach_worker` | **unchanged** (`42501`) |
| worker: `GRANT SELECT ON "Lead" TO anon` | **unchanged** (warning) |

Grant surface hash before and after: **identical** (630 grant rows).
Browser-role privileges: **0 before, 0 after**. Neither restricted role holds
`GRANT OPTION` on any object. **Conclusion: neither role can change grants.**

For completeness: when the faulty assertion first fired, a repair was run
immediately and the full-surface fingerprint was confirmed unchanged from the
baseline, so nothing was altered at any point.

### 0B.6 Worker-role permissions — 31/31 PASS

Grants held by `outreach_worker`: **SELECT on 28 tables, INSERT/UPDATE on 15,
DELETE on 0**, plus **column-level SELECT on 9 `User` columns only**.

`User` column grants are exactly: `id`, `email`, `name`, `role`, `workspaceId`,
`emailVerified`, `defaultSenderAccountId`, `createdAt`, `updatedAt`. Every
secret column is excluded by omission, and the denials were confirmed live.

**Denied — all `sqlstate=42501`, session live after each:**

| Category | Denials verified |
| --- | --- |
| Excluded tables | `RefreshToken`, `LeadImportPreview` |
| Secret `User` columns | `passwordHash`, `resetToken`, `resetTokenExpiry`, `verifyToken`, `verifyTokenExpiry`, `sessionVersion`, `sessionsValidFrom`, and `SELECT *` |
| Secret writes | `UPDATE User.passwordHash` |
| DELETE anywhere | `SendWorkItem`, `EmailLog`, `Lead` |
| Writes to read-only tables | `UPDATE Workspace`, `INSERT Campaign` |
| DDL | `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE` |
| Roles / policies | `ALTER ROLE`, `CREATE POLICY`, `DISABLE ROW LEVEL SECURITY` |
| Platform / ledger | `auth.users`, `storage.objects`, `vault.decrypted_secrets`, read and UPDATE `_prisma_migrations` |

`LeadImportPreview` is **not** reachable by the worker, and no worker path needs
it — import preview is a request-time concern. That is the correct outcome.

**Allowed operational reads, matched to real worker queries:** `SendWorkItem`
(claim-queue columns `state`, `leadId`, `brandId`, `claimedBy`,
`leaseExpiresAt`, `attempts`), `JobLock`, `Campaign` / `BatchStep` / `FollowUp`,
`EmailUsage` / `EmailRetry` / `EmailSuppression`, `SenderAccount` /
`SenderDayUsage`, and the permitted `User` columns.

**Forbidden-DDL hygiene:** every probe target was namespaced with a unique
`p8a_probe_<base36>` run id. A follow-up catalog sweep for `p8a_probe_%` returned
**0 relations, 0 schemas, 0 roles, 0 policies, 0 columns, 0 types**. Nothing was
created.

### 0B.7 Defect 1 — the worker cannot release a job lock

**`lib/jobs/lock.ts` needs `DELETE` on `JobLock`, and `outreach_worker` does not
have it.** Traced from source, then confirmed live:

| Source | Operation |
| --- | --- |
| `lock.ts:27` | `tx.jobLock.deleteMany(...)` — clears an expired lock inside `acquireLock` |
| `lock.ts:49` | `prisma.jobLock.delete(...)` — `releaseLock` |
| `lock.ts:61` | `prisma.jobLock.deleteMany(...)` — cleanup sweep |

`has_table_privilege('outreach_worker','public."JobLock"','DELETE')` → **false**,
and a live `DELETE FROM "JobLock" WHERE false` as the worker returns `42501`
(session healthy afterwards, so this is a permission decision).

So **`acquireLock` would fail on its first call** once `BACKGROUND_JOBS_ENABLED`
becomes true. Every other traced worker operation is covered by existing grants
(`senderAccount.update`/`updateMany`, `campaign.findMany`, `workspace.findMany`).

Deliberately **not fixed here**: this phase does not change permissions to make
something pass, and the right fix is a design choice for Phase 8B — either grant
`DELETE` on `JobLock` alone (one narrow table, not a broad grant), or rewrite
lock release as an `UPDATE` that expires the lock so the worker keeps zero
DELETE rights anywhere. The second is preferable on principle.

### 0B.8 Defect 2 — default privileges will re-expose future tables

`pg_default_acl` in `public` carries Supabase's stock defaults, granting
`anon`, `authenticated` and `service_role`:

- **`arwdDxtm` (effectively ALL) on every future table**,
- `rwU` on every future sequence,
- `X` on every future function,

for objects created by either `postgres` or `supabase_admin`.

Browser-role grants are **0 today** — the 31 existing tables were explicitly
revoked — but that is a one-time cleanup, not a standing guarantee. **The next
migration that adds a table silently grants `anon` and `authenticated` full DML
on it**, leaving RLS as the only barrier.

Not changed here (it is a permission change, and `ALTER DEFAULT PRIVILEGES` is
schema-level state). **Phase 8B should add `ALTER DEFAULT PRIVILEGES IN SCHEMA
public REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM anon, authenticated` as a
migration**, and the post-migration grant check should be a standing assertion
rather than a manual step.

### 0B.9 RLS and browser-role results

| Check | Result |
| --- | --- |
| Application tables with RLS enabled | **31 of 31** ✅ |
| Application tables with RLS disabled | **0** ✅ |
| Policies present | **60** ✅ |
| `anon` table privileges in `public` | **0** ✅ |
| `authenticated` table privileges in `public` | **0** ✅ |
| `PUBLIC` table privileges in `public` | **0** ✅ |
| Tables owned by a restricted role | **0** ✅ |
| Sequences owned by a restricted role | **0** ✅ |
| Restricted roles with `BYPASSRLS` | **0** ✅ |
| `SECURITY DEFINER` views | **0** ✅ |
| `SECURITY DEFINER` functions | 1 — see below |
| Policy / grant / ownership / role drift | **none** (fingerprint identical) ✅ |

The single `SECURITY DEFINER` function is `public.rls_auto_enable()`, owned by
`postgres`, with a pinned `search_path=pg_catalog` (so it is not a
`function_search_path_mutable` finding) and **no `EXECUTE` privilege** for
`outreach_app`, `outreach_worker`, `anon` or `authenticated`. It is the Phase 7
event-trigger helper. No new `SECURITY DEFINER` exposure exists.

**The application role does not bypass RLS**, by either route: `rolbypassrls` is
false and it owns nothing. §6's analysis therefore now holds in force rather than
in principle — with the unchanged caveat that **RLS here is not per-user
isolation**. `outreach_app` is one role shared by every user, its policies are
`USING (true)`, and `auth.uid()` is null in every session the application opens.
Per-user, per-brand and owner scoping is enforced in
`lib/server/brandAccess.ts` and by the composite foreign keys. Nothing in this
attempt installs request-scoped database context, and nothing here should be read
as claiming the database role provides per-user identity.

### 0B.10 Migration ledger and checksums

| Migration | Ledger checksum | Committed file SHA-256 | Match | Steps | Rolled back |
| --- | --- | --- | --- | --- | --- |
| `20260909120000_baseline_empty_application_schema` | `4d7468fe…cd070` | `4d7468fe…cd070` | ✅ | 1 | no |
| `20260910090000_add_runtime_fk_indexes` | `28184b74…4aae2` | `28184b74…4aae2` | ✅ | 1 | no |

Both `finished_at` set, both `rolled_back_at` null. Checksums computed from the
committed `migration.sql` files and compared to the ledger: **identical**.

`prisma migrate status` was **not** run — it connects, and the ledger was read
directly through the owner connection instead, which is strictly less invasive.
No migration was applied, resolved, pushed, pulled or reset.

### 0B.11 Database preservation — before and after identical

Both snapshots taken through the owner connection. No Auth record, email, or
private row was displayed — counts only.

| Metric | Before | After | Expected |
| --- | --- | --- | --- |
| Application tables | 31 | **31** | 31 ✅ |
| Enums | 15 | **15** | 15 ✅ |
| Applied migrations (healthy) | 2 | **2** | 2 ✅ |
| Application rows, all tables | 0 | **0** | 0 ✅ |
| Non-empty application tables | 0 | **0** | 0 ✅ |
| Auth users | 1 | **1** | unchanged ✅ |
| Storage objects | 0 | **0** | unchanged ✅ |
| Extensions | 5 | **5** | unchanged ✅ |
| Event triggers | 7 | **7** | unchanged ✅ |
| RLS-enabled tables | 31 | **31** | unchanged ✅ |
| Policies | 60 | **60** | unchanged ✅ |
| Browser-role + `PUBLIC` grants | 0 | **0** | 0 ✅ |
| Full surface fingerprint | `2dfc6134…` | **`2dfc6134…`** | identical ✅ |

The fingerprint hashes every table grant, policy (including `USING` and
`WITH CHECK` text), object ownership, per-table RLS flag, the three roles'
attributes, every extension and every event trigger into one value. **A
field-by-field diff of the two snapshots returns no differences.**

No application data was inserted, updated or deleted. No schema object was
created, altered or dropped. No role, grant, policy or migration changed. No
applied migration file was touched.

### 0B.12 Hosted advisors — still denied, still an open gate

| Advisor | Attempts | Result |
| --- | --- | --- |
| `security` | 1 | `You do not have permission to perform this action` |
| `performance` | 1 | `You do not have permission to perform this action` |

Each attempted **once**, against `pshgednlxgrrsbyqvagl`. Not retried, not
reproduced against another project, and **not** claimed as a pass. The manual
catalog equivalents in §7 and the checks in §0B.9 are reported separately and are
**not** the hosted-advisor result. This remains an external gate outside the
repository's control.

### 0B.13 Static and unit results

```
npm run typecheck → 0 errors
npm run lint      → 0 warnings, 0 errors
npm run test:unit → 258 tests, 258 pass, 0 fail
git diff --check  → clean (CRLF notices only)
```

No source file was changed in this attempt, so the 258 tests from `3d98289` stand
unchanged and no production build was warranted. The two defects in §0B.7 and
§0B.8 are database-side and not expressible as unit assertions against the
current code; they are carried as Phase 8B prerequisites instead. No existing
assertion was weakened, skipped or removed.

### 0B.14 Phase 8B prerequisites, in order

**1. Worker-scoped Prisma client (unchanged from §0.8, still the first item).**
`WORKER_DATABASE_URL` authenticates correctly — that is now proven — but **it is
still read only by the validation check in `lib/config/databaseRoles.ts`, and no
Prisma client is built from it.** Every job in `lib/jobs/` imports the shared
singleton in `lib/db/client.ts`, which the datasource builds from
`DATABASE_URL`. So the worker would still run as `outreach_app` today.

> **A URL that authenticates is not a worker that works.** Nothing in §0B should
> be read as saying the worker runtime is operational.

The work, in order:

   1. Build a worker-scoped Prisma client from `WORKER_DATABASE_URL`, falling
      back deliberately and loudly rather than silently.
   2. Move every `lib/jobs/*` path — and the dispatcher/retry code they reach —
      onto that client.
   3. Verify no request-time code path imports it, so a web request can never
      acquire worker credentials. An import-graph assertion is the reliable form.
   4. Re-run the worker permission matrix against the real job code before
      `BACKGROUND_JOBS_ENABLED` is ever set.

**2. Resolve the `JobLock` DELETE gap (§0B.7)** — preferably by making lock
release an `UPDATE`-based expiry so the worker keeps zero DELETE rights.

**3. Revoke the default privileges (§0B.8)** as a migration, so future tables are
not auto-granted to `anon` and `authenticated`.

**4. Correct the pooler port (§0B.1)** on the two restricted URLs to 6543.

**5. Then** the guarded seed and the integration and concurrency work in §8.

Phase 8C (the manual browser checklist in §11) remains untouched.

### 0B.15 Safety confirmation for this attempt

- No `.env` value reached output at any point. Only variable names, role names,
  ports, SQLSTATEs, counts and boolean classifications were emitted. Every
  error was passed through a redactor that strips each URL, password, username
  and hostname, then any residual DSN-, host- or IP-shaped text.
- `.env` was not modified, copied, printed or committed. No URL was ever placed
  in a command-line argument.
- No capability flag was changed; all six remain `false`.
- **No provider or email testing occurred.** No email was sent; no Brevo,
  Resend or other provider credential was read or used.
- No worker, scheduler or cron was started. No seed ran.
- **No successful application DML.** Every write attempted was expected to be
  refused, and every one was.
- No schema change, no migration applied, resolved, pushed, pulled or reset.
- No probe object was created — catalog sweep for `p8a_probe_%` returned zero of
  every object class.
- No Supabase Auth user, Storage object, Vault secret, extension or platform
  object was read, displayed or altered.
- No browser automation. No deployment. No Git push.
- **Phase 8A passes. The application is not production-ready.** Phase 8B
  (worker client, integration, concurrency) and Phase 8C (browser, provider,
  deployment) remain separate and unstarted.

---


## 1. The blocker, stated plainly

> **Superseded — see §0B.** This blocker is resolved. Both roles have `LOGIN`,
> `DATABASE_URL` authenticates as `outreach_app`, `WORKER_DATABASE_URL` as
> `outreach_worker`, and both were verified live. The runtime is no longer the
> schema owner and the RLS layer is no longer inert. The rest of this section is
> the attempt-1 record, kept for history.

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

> **The `login` column is out of date — see §0B.3.** Both restricted roles now
> have `LOGIN`, re-read from `pg_roles` after the grant. Every other attribute in
> the table below was re-verified and is unchanged: no SUPERUSER, CREATEDB,
> CREATEROLE, REPLICATION or BYPASSRLS on either role, and neither owns a table
> or sequence.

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

## 4. Connection architecture (in force for runtime and migration; see §0B)

| Connection | Variable | Role | Purpose |
| --- | --- | --- | --- |
| Migration | `MIGRATION_DATABASE_URL` (or the existing `DIRECT_URL`) | `postgres` | DDL only. Session mode, port 5432. Never serves a request. |
| Runtime | `DATABASE_URL` | `outreach_app` | Full DML on application tables. No DDL, not the owner, subject to RLS. |
| Worker | `WORKER_DATABASE_URL` | `outreach_worker` | Narrower: no `DELETE` anywhere, no `RefreshToken`, no secret `User` column. Only needed once `BACKGROUND_JOBS_ENABLED=true`. |
| Seed | `SEED_DATABASE_URL` | privileged | Only behind the seed's two capability guards. |

**Reality at attempt 1: `DATABASE_URL` and `DIRECT_URL` both authenticated as
`postgres`.** The runtime was the owner.

**Reality as of 2026-09-12 (§0B) — verified live:**

- **Migration row: in force.** `MIGRATION_DATABASE_URL` and `DIRECT_URL` both
  authenticate as `postgres`, session mode.
- **Runtime row: in force.** `DATABASE_URL` authenticates as `outreach_app`. Its
  full permission boundary was verified (§0B.4). One deviation: it is on port
  5432, not the 6543 this table assumes (§0B.1).
- **Worker row: credential in force, runtime NOT.** `WORKER_DATABASE_URL`
  authenticates as `outreach_worker` and that role's grants are exactly as
  described (§0B.6) — but **nothing builds a Prisma client from it**, so the
  worker would still run as `outreach_app` (§0B.14). The "no `DELETE` anywhere"
  property is also currently a defect rather than a feature: `lib/jobs/lock.ts`
  needs `DELETE` on `JobLock` (§0B.7).
- **Seed row: not in force.** `SEED_DATABASE_URL` is unset; the seed falls back to
  `MIGRATION_DATABASE_URL` and has never run.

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

1. ~~**The runtime has still never connected as a restricted role.**~~
   **Resolved in §0B.** All four connections authenticate as their intended
   roles; the runtime is `outreach_app`, not the owner, and its permission
   boundary was verified live. What remains true is narrower: RLS is **not**
   per-user isolation (§6, §0B.9), and per-user scoping still depends on the
   backend.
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
6. **No real application query path has run.** Prisma Client *does* now connect
   and read through `outreach_app` (§0B.4), but only via direct raw reads in the
   verification harness — no route, service or capability-flagged code path has
   executed against this schema. That is Phase 8B.
7. **`WORKER_DATABASE_URL` authenticates, but nothing uses it.** The credential
   is verified (§0B.2) and the worker's grant surface is verified (§0B.6), but no
   Prisma client is constructed from it, so once background jobs are enabled the
   worker would still run as `outreach_app` (§0B.14). The first Phase 8B
   prerequisite.
8. **The worker cannot release a job lock.** `lib/jobs/lock.ts` needs `DELETE` on
   `JobLock`; `outreach_worker` does not have it, so `acquireLock` would fail on
   its first call (§0B.7).
9. **Default privileges will auto-grant future tables to the browser roles.**
   Browser-role grants are zero today, but `pg_default_acl` in `public` still
   carries Supabase's stock `anon`/`authenticated` defaults (§0B.8).
10. **Both restricted URLs are on port 5432, not 6543** — session mode rather
    than transaction mode (§0B.1). Harmless for verification, wrong for a
    deployed runtime.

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
