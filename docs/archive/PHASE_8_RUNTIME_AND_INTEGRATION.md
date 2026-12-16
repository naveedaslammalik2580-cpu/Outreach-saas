# Phase 8 — runtime hardening and database integration

**Phase 8A: COMPLETE. Phase 8B: COMPLETE. Phase 8C: not started.**

Read **§0C and §0D first** — together they are the current state. §0D is the
authentication closure check, which corrected a wrong statement in §0C about how
credential revocation works. §0B is the Phase 8A verification that passed; §0 is
the attempt that stopped at a placeholder host; §1–§12 are the first attempt,
preserved because the migration, the index-selection reasoning and the catalog
evidence in them are still accurate.

The forward index migration is applied and verified, and as of §0B **all four
connections authenticate as their intended roles: the runtime is no longer the
schema owner, and the row-level-security layer configured in Phase 7 is no longer
inert.** The restricted roles' permission boundaries were verified live, 61
assertions with no failures and no inconclusive results, and the database is
byte-for-byte unchanged.

Phase 8B then closed the three defects §0B recorded: the worker now uses its own
`outreach_worker` client through an ambient identity (§0C.2), the job lock works
without any `DELETE` grant (§0C.3), and a forward migration stops future tables
being granted to the browser roles (§0C.4). The guarded seed ran once and its
fixture is retained for Phase 8C, and **62 real-database tests pass**, including
nine concurrency races on genuinely separate connections (§0C.6).

**The system is still not production-ready.** Phase 8C browser testing, provider
testing, the hosted advisors and deployment verification all remain outstanding,
and no worker or cron has ever been started (§0C.10).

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
| Phase 8B starting commit | `78eb725` — clean working tree |
| Phase 8B date | 2026-09-12 — worker isolation, migration 3, real tests (§0C) |
| Closure check | 2026-09-12 — session-version revocation boundary (§0D), from `ac3f06f` |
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

> **All four resolved in §0C.** Items 1 and 2 were implemented (§0C.2, §0C.3),
> item 3 became migration `20260912120000_revoke_default_browser_grants` (§0C.4),
> and item 4 was corrected by the operator and re-verified (§0C.1). Item 5, the
> seed and the integration and concurrency work, is done (§0C.6, §0C.7). Kept as
> the record of what Phase 8A handed over.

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

## 0C. Phase 8B — 2026-09-12 — worker isolation, forward migration, real integration and concurrency

Starting commit `3d98289` → `78eb725` (Phase 8A) → this phase. Working tree clean
at start.

Phase 8B closes the three defects Phase 8A recorded, applies one narrow forward
migration, and replaces the in-memory "concurrency" evidence with results from
genuinely separate database connections.

**Everything in §0B remains true. What changed is that the worker now actually
uses its own credential, and the concurrency claims are now evidence.**

### 0C.1 Transaction-pooler correction — verified

The operator moved `DATABASE_URL` and `WORKER_DATABASE_URL` from port 5432 to
6543, keeping `pgbouncer=true` and `sslmode=require`. Owner connections stay on
5432.

| Check | `DATABASE_URL` | `WORKER_DATABASE_URL` | `DIRECT_URL` / `MIGRATION_DATABASE_URL` |
| --- | --- | --- | --- |
| `current_user` | `outreach_app` ✅ | `outreach_worker` ✅ | `postgres` ✅ |
| Port in URL | 6543 ✅ | 6543 ✅ | 5432 ✅ |
| `pgbouncer=true` | ✅ | ✅ | n/a |
| `sslmode=require` | ✅ | ✅ | n/a |
| Project ref | matches ✅ | matches ✅ | matches ✅ |
| Authenticates as `postgres` | no ✅ | no ✅ | yes (intended) |

**`inet_server_port()` is not a pooling-mode signal** and was mis-read as one in
§0B.1. It reports the *backend* Postgres port behind Supavisor, which is 5432 on
every connection regardless of which pooler endpoint was dialled. So the §0B
"port 5432" finding was a measurement artefact layered on a real configuration
issue; the URLs genuinely were on 5432 then, and genuinely are on 6543 now.

Mode was instead proved behaviourally. Eight client connections were opened and
all held open, each running one short statement reporting its backend pid:

| Connection | Live clients | Distinct backends | Verdict |
| --- | --- | --- | --- |
| `DATABASE_URL` | 8 | **1** | **transaction-pooled** |
| `WORKER_DATABASE_URL` | 8 | **1** | **transaction-pooled** |
| `MIGRATION_DATABASE_URL` | 8 | **8** | session-pinned |

In session mode one backend is pinned per client for that client's lifetime, so
eight live clients must show eight backends. Sharing is only possible under
transaction pooling, which makes the runtime and worker result positive proof and
the migration result its control. A single-connection probe (stable pid, session
GUC retained) is inconclusive at zero load and was reported as such rather than
claimed either way.

### 0C.2 Worker-scoped database client

The §0B.8 / §0B.14 defect: `WORKER_DATABASE_URL` authenticated correctly and
nothing used it. Every `lib/jobs/*` module reached the database through the
`DATABASE_URL` singleton, so jobs would have run as `outreach_app`.

**Why per-module imports were not the fix.** Jobs do almost no direct querying.
They call into `lib/server/*`, `lib/db/*` and `lib/email/*`, and *those* modules
import `prisma` directly. Threading a client parameter through all of them is a
large refactor of code that request paths also use, and a single missed call site
silently restores the broad credential — the failure mode would be invisible.

**So identity is ambient, not passed.**

| Module | Role |
| --- | --- |
| `lib/db/context.ts` | An `AsyncLocalStorage` holding `'application'` or `'worker'`. `runAsWorker(reason, fn)` enters worker identity; `currentDatabaseIdentity()` reads it, defaulting to `application`. |
| `lib/db/workerClient.ts` | Builds the `outreach_worker` client lazily, fails closed, caches on `globalThis` for hot reload. |
| `lib/db/client.ts` | `prisma` resolves its target **per property access**: worker client inside a worker context, application client everywhere else. |
| `lib/jobs/runner.ts` | The single place worker identity is entered — wrapping both the lock statements and the job body. |

Consequences that matter:

- Every shared service follows automatically, with no call-site changes and
  nothing to forget.
- `AsyncLocalStorage` follows the async call tree, so a job and a concurrent HTTP
  request on the same process keep separate identities.
- The context unwinds when a job settles, **including on failure**, so a crashed
  job cannot leak worker identity into later work.
- Nothing resolves to the worker client without an active worker context, so a
  request path cannot construct it even by accident.

**Fail-closed rules, all tested.** `WORKER_DATABASE_URL` must be present,
parseable, and authenticate as `outreach_worker`. Absent, unparseable, or any
other role throws `WorkerDatabaseConfigError`. **It never falls back to
`DATABASE_URL`** — that silent fallback is exactly how jobs ended up on the wrong
role. Construction is lazy, so importing the job graph reads no credential and
opens no socket (`next build` and the unit suite both import it without a worker
credential). Every message names variables and roles only; one test asserts no
message contains a password, host, URL or port.

`BACKGROUND_JOBS_ENABLED=false` still short-circuits `runJob` before the lock is
touched, so none of this starts a worker.

**Import boundary, and its one honest exception.** Scans over `app/`,
`components/` and `middleware/` assert no module imports the worker client or any
`lib/jobs/*` module (`types` excepted — type-only, no runtime reach).

`app/api/jobs/run/route.ts` is **allowlisted by name**. It is the deliberate
manual job trigger: admin-only via `withAuth` plus a `Role.ADMIN` check, and
guarded by `isBackgroundJobsEnabled()` before anything else runs. Invoking job
code is its entire purpose. Allowlisting it by exact path means any *other* route
importing the worker client fails the scan instead of passing silently. A
separate scan asserts `runAsWorker` appears nowhere outside
`lib/jobs/runner.ts` and `lib/db/context.ts`.

Each scan carries a **control case** that finds a known positive, so a clean
result is trustworthy rather than a scanner that silently matched nothing.

### 0C.3 JobLock without DELETE

The §0B.7 defect: `lib/jobs/lock.ts` deleted rows to clear, release and sweep,
and `outreach_worker` holds `DELETE` on zero tables, so `acquireJobLock` would
have failed on its first call.

A lock row is now **permanent state whose `expiresAt` says whether it is held**,
rather than a row whose existence says so.

| Operation | Implementation | Grants needed |
| --- | --- | --- |
| Acquire | `INSERT … ON CONFLICT (name) DO UPDATE SET … WHERE "JobLock"."expiresAt" <= now() RETURNING name` | INSERT, UPDATE |
| Renew | `UPDATE … WHERE name = $1 AND "lockedBy" = $token AND "expiresAt" > now()` | UPDATE |
| Release | `UPDATE … SET "expiresAt" = now() - interval '1 second' WHERE name = $1 AND "lockedBy" = $token` | UPDATE |
| Sweep | **removed** — `countExpiredJobLocks` only reads | SELECT |

Properties, each verified against the live database:

- **Atomic, exactly one winner.** Acquisition is a single statement.
  `ON CONFLICT DO UPDATE` takes a row-level lock, so racing workers serialise in
  the database, and `RETURNING` yields a row only to the caller that actually
  took the lock. No transaction, no in-process mutex, no read-then-write window.
- **Database time throughout.** All expiry uses `now()`, so clock skew between
  instances cannot steal a live lock or expire one early. No current-time CHECK
  constraint is involved — expiry is evaluated per statement, never enforced on
  the row.
- **Ownership.** Each acquisition mints a fresh token in `lockedBy`. Renew and
  release both require it, so a holder that lapsed cannot extend or release a
  lock another worker now owns.
- **No growth.** Row count is bounded by the five job names, so there is nothing
  to sweep — which is what removes the need for `DELETE` entirely rather than
  merely relocating it.

**Crash-recovery semantics.** A worker that dies mid-job never runs its release.
The row keeps `expiresAt` in the future until the TTL elapses, so the job is
skipped for at most `ttlMs` (120 s default); the next tick after that reclaims it
through the `expiresAt <= now()` branch. The cost of a crash is therefore
**bounded delay, never a permanently stuck job** — which is the failure the
delete-based design risked if a crash left a row nothing could remove. A job that
runs longer than its TTL may be started concurrently by another instance, so jobs
must finish inside the TTL or call `renewJobLock` while working.

`outreach_worker` still holds **DELETE on zero tables**, asserted directly.

### 0C.4 Default-privilege migration

| | |
| --- | --- |
| Name | `20260912120000_revoke_default_browser_grants` |
| Committed before applying | yes — commit `bc28741` |
| SHA-256 of committed file | `fc71c8c8a237e86116a20f796851761d37ef7177682ba74fc93333b5571e0290` |
| Ledger checksum after applying | **identical** |
| `applied_steps_count` | 1 |
| `rolled_back_at` | `NULL` |
| Applied through | `npm run db:migrate:deploy` → `scripts/with-migration-url.cjs` → `MIGRATION_DATABASE_URL` |

**Grantors were inspected rather than assumed.** `pg_default_acl` in `public` has
**two** grantors exposing the browser roles, not one:

| Grantor | Object types | Altered here |
| --- | --- | --- |
| `postgres` | tables, sequences, functions | **yes** |
| `supabase_admin` | tables, sequences, functions | **no — cannot be** |

`postgres` is **not a member of `supabase_admin`**
(`pg_has_role('postgres','supabase_admin','MEMBER')` is false), so a migration
running as `postgres` cannot alter that role's defaults and attempting it would
abort the migration. `postgres` and `supabase_admin` are also the **only** two
roles that can create in `public` (`outreach_app`, `outreach_worker`, `anon`,
`authenticated` and `service_role` all lack CREATE there), and Prisma migrations
run as `postgres` — so covering `postgres` covers every object this repository
will ever create. Objects created by `supabase_admin` are platform objects. That
residue is a **platform-level item outside this repository's control**, recorded
here rather than worked around.

`service_role` deliberately keeps its default access: it is the server-side
service-key role, not browser-reachable, and revoking it breaks the dashboard and
management API. Only `anon`, `authenticated` and `PUBLIC` are revoked, scoped
`IN SCHEMA public`. No Supabase-managed schema (`auth`, `storage`, `vault`,
`graphql`, `graphql_public`, `realtime`, `extensions`) is referenced. The
migration grants nothing to anyone and alters no existing object.

**Proof, before and after, with a uniquely named probe table inside a transaction
that was always rolled back:**

| | Browser-role grants on a newly created table |
| --- | --- |
| Before the migration | `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` for **both** `anon` and `authenticated` |
| After the migration | **none** |

`postgres` and `service_role` retain theirs. A new sequence gains **zero**
browser usage privileges. RLS is still auto-enabled on new tables by the
`rls_auto_enable` event trigger — unchanged, and now defence in depth rather than
the only barrier. The default ACL for `postgres` in `public` now reads
`{postgres=…,service_role=…}` for all three object types, with `anon` and
`authenticated` gone.

Post-rollback checks confirmed **0 leftover probe relations** and 31 application
tables. The two previously applied migrations were **not edited** and their files
remain byte-identical (`4d7468fe…`, `28184b74…`). `migrate resolve` was not used;
no schema-changing command other than this one `migrate deploy` was run.

**Capability controls were enabled for the migration child process only**
(`DATABASE_OPERATIONS_ENABLED=true` as a command-scoped prefix). `.env` was not
edited, and was re-read afterwards to confirm every flag is still `false`.

### 0C.5 Worker permissions, re-verified — 15/15

Through `WORKER_DATABASE_URL`, after the code and migration changes. Every
expected denial runs in auto-commit with a `SELECT 1` liveness probe afterwards,
and `assertDenied` **rejects `25P02` explicitly** rather than counting an aborted
transaction as a pass. No `25P02` occurred.

One method detail worth recording, because it was found by the helper refusing to
lie: a run of this suite failed with `P1017` — the transaction pooler closed a
connection that had been open for several minutes. `assertDenied` reported that as
a wrong-reason failure rather than a denial, which is correct: a closed socket
proves nothing either way. It now retries **once, and only for a lost
connection**, reconnecting first; every other outcome is still decided on the
first attempt, so the retry cannot turn a real failure into a pass. Two
consecutive losses fail the assertion explicitly.

| Area | Result |
| --- | --- |
| Authenticates as `outreach_worker`; app client still `outreach_app` | pass |
| Required operational reads (claim-queue columns, JobLock, Campaign, Workspace, SenderAccount, EmailUsage, EmailSuppression, permitted `User` columns) | pass |
| Required INSERT and UPDATE, inside a rolled-back transaction, rollback proven | pass |
| `DELETE` denied on `JobLock`, `SendWorkItem`, `EmailLog`, `Lead`, `Notification`, `ActivityLog` | pass (`42501`) |
| `RefreshToken` unreachable for read and write | pass |
| `LeadImportPreview` unreachable — no worker path needs it | pass |
| Secret `User` columns (`passwordHash`, `resetToken`(+Expiry), `verifyToken`(+Expiry), `sessionVersion`, `sessionsValidFrom`) and `SELECT *` | pass |
| DDL, `CREATE`/`ALTER ROLE`, `CREATE POLICY`, `DISABLE ROW LEVEL SECURITY` | pass, and a catalog sweep proved no object was created |
| `auth`, `storage`, `vault`, and the migration ledger | pass |
| Grants cannot be changed — asserted on the **catalog**, not on a throw | pass, surface hash unchanged |
| Role attributes still restricted; worker `DELETE` grants = 0 | pass |
| Default privileges no longer name `anon`/`authenticated` | pass |

Job-lock acquisition, renewal, expiry recovery and release all work **without any
DELETE grant** — see §0C.6.

### 0C.6 Real integration and concurrency results

Run as separate suites via `npm run test:db`, which compiles `tsconfig.db.json`
and boots `tests/db/bootstrap.cjs`. The bootstrap enables
`DATABASE_OPERATIONS_ENABLED` **in the test process only** (the control is off in
`.env`, which is the correct production posture), and **refuses to run** if
`EMAIL_DELIVERY_ENABLED`, `BACKGROUND_JOBS_ENABLED` or `ALLOW_DATABASE_SEED` is
enabled.

| Suite | Tests | Pass | Fail |
| --- | --- | --- | --- |
| `tests/db/worker-permissions.test.ts` | 15 | **15** | 0 |
| `tests/db/job-lock.test.ts` | 13 | **13** | 0 |
| `tests/db/integration.test.ts` | 25 | **25** | 0 |
| `tests/db/concurrency.test.ts` | 9 | **9** | 0 |
| **Total** | **62** | **62** | **0** |

**No provider was contacted.** `globalThis.fetch` is replaced for the life of the
integration suite with a guard that records the URL and throws; two tests assert
the recorded list is empty, at the start and at the end. The suite does not rely
on delivery merely being disabled.

**Integration coverage (25).** Workspace isolation; brand membership determining
visible brands; admin-versus-member reach; owner isolation between two members;
cross-workspace brand, owner and membership rejection (composite FKs, `P2003`);
lead uniqueness on `(workspaceId, brandId, ownerId, normalizedEmail)` including
the mixed-case collision (`P2002`); the same address allowed for a different
owner and a different brand; member-plus-memberships atomicity with a proven
rollback; approval fingerprint stability and invalidation on a material edit;
unapproved campaigns not dispatchable; sender capacity reserve/commit/usage and
refusal at the limit; **an uncertain send keeping its capacity reserved**;
workspace-wide suppression not leaking across tenants; reply attribution to the
exact `EmailLog`; `sessionVersion` advance; notification and activity scoping;
and the restricted app and worker roles exercised through their real clients.

**A schema gap this surfaced, worth recording precisely.** `LeadReply.lead` is a
composite FK on `(leadId, brandId)`, so a reply can never point at a lead in
another brand — the database refuses it. But `LeadReply.emailLog` is a
**single-column** key on `emailLogId`, so **the database does not constrain the
referenced `EmailLog` to the same brand.** What closes the gap is
`recordInboundReply` in `lib/server/replies.ts`, which resolves the original with
`findFirst({ id, workspaceId, brandId, leadId })` and creates nothing when the
tuple does not match. The test now pins **both** halves — the composite FK
rejection, the backend lookup returning null for a cross-brand log, and the
database-level permissiveness stated explicitly — so that a future composite FK
on `(emailLogId, brandId)` causes a deliberate test update rather than passing
unnoticed. **No migration was added for it**: this phase's migration scope was
default privileges, and adding foreign keys is a separate, reviewable change.

**Concurrency coverage (9), all on genuinely separate connections.** Every
contender gets its own `PrismaClient`; connections are warmed *before* the
barrier so TLS and pool setup cannot stagger them into a sequence; a barrier
releases all participants only once every one has arrived, so **no test relies on
sleeps**; and overlap is *proved* rather than assumed — contenders record
`txid_current()` and `pg_backend_pid()`, and the quota test asserts the
transaction ids genuinely differed.

| Race | Contenders | Expected | Observed |
| --- | --- | --- | --- |
| Sender quota reservation | 6 for 3 units | ≤3 winners, limit never exceeded | winners = recorded usage ≤ 3 |
| Duplicate lead insertion | 5 identical | exactly 1 | 1 winner, 4 losers all `P2002`, final count 1 |
| Work-item claiming | 6 workers, 1 item | exactly 1 | 1 claim, `attempts = 1` |
| Expired-lease recovery | 4 workers | exactly 1 | 1 recoverer, new lease in the future |
| Webhook/event idempotency | 5 deliveries | recorded once | 1 insert, 1 row |
| Job-lock acquisition | 8 workers | exactly 1 | 1 winner, 7 losers, 1 row |
| Expired job-lock recovery | 6 workers | exactly 1 | 1 winner, dead holder's row taken over not duplicated |
| Password reset vs refresh rotation | 2 | no live stale token | 0 live tokens, generation advanced |
| Reset vs login issuance | 2 | no usable pre-reset token | invariant held in both orders |

Losers are asserted to have lost **for the right reason** — a unique violation,
not a timeout — and a serialisation or deadlock loss is counted as a legitimate
loser rather than failing the test. Final state is always read back through an
independent connection.

On the session races — **corrected in §0D; the wording that stood here was
wrong.** It described validation as comparing `RefreshToken.createdAt` against
`sessionsValidFrom`, and the tests as written against that. Timestamp comparison
is precisely the design this application rejected, because `iat` and a stamped
revocation time are only accurate to the second and cannot separate a credential
minted in the same second as the reset meant to kill it.

The authority is the integer **`User.sessionVersion`**, carried on every access
and refresh JWT as an `sv` claim. `sessionsValidFrom` is informational only.
Production code was never wrong about this; the Phase 8B session-race tests were,
and both they and this paragraph are fixed. See §0D for the full trace.

**Cleanup.** Every row a suite creates carries a `P8B_<run>_` id prefix, and
cleanup deletes only rows matching it, table by table in child-before-parent
order, through the owner connection. **Nothing is ever truncated**, and seeded
data cannot be matched. Suites clean only the tables they touched — cleaning all
31 per test cost ~15 s per test against a remote database and was the reason the
first run looked hung.

### 0C.7 Seed execution and retained data

Reviewed against every §7 criterion **before** running, and run exactly once.

| Criterion | Result |
| --- | --- |
| Only fictional data; unroutable addresses | pass — every address is `.example` / `.invalid`, reserved by RFC 2606 / 6761 |
| Two workspaces, multiple brands and users | pass — 2 workspaces, 4 brands, 5 users |
| Same normalized address across brands and owners | pass — one normalized address owned by 3 different people |
| Admin and member brand assignments | pass — 4 memberships, admin reaching more than one brand |
| Non-dispatchable campaigns, sequences, replies, notifications, history | pass — campaigns `DRAFT`/`PAUSED`, batches `COMPLETED`/`PAUSED_BY_USER`/`DRAFT`, work items all terminal |
| An uncertain send whose reserved capacity stays held | pass — `SendOutcome.UNCERTAIN` with a `SenderDayUsage` row keeping `reserved: 1` |
| No real recipient, provider identifier, sender credential or routable job | pass |
| Preserves unrelated data | pass — **no `deleteMany`, `TRUNCATE` or raw SQL anywhere in the seed** |
| Never enables jobs or email | pass — it only reads the two guards |
| Predictable on repeated execution | **partial, and worth stating plainly** |

On the last point: the seed uses `create`/`createMany` throughout and **no
`upsert`**, so it is single-shot. A second run fails on unique constraints rather
than duplicating or corrupting — predictable, but **not idempotent**. Acceptable
for the one-time run this phase performs; re-seeding requires clearing the
fixture first.

Both guards were enabled **for the seed child process only**
(`DATABASE_OPERATIONS_ENABLED=true ALLOW_DATABASE_SEED=true` as a command
prefix). `.env` was not edited, and was re-read afterwards: all four controls
still `false`. The seed resolved its connection through the implemented
privileged fallback — `SEED_DATABASE_URL` is unset, so it used
`MIGRATION_DATABASE_URL` — and logged only the **variable name** and role.

**Row counts.**

| | Before seed | After seed |
| --- | --- | --- |
| Total application rows | **0** | **90** |
| Non-empty application tables | 0 | 24 |
| Phase 8B test rows (`P8B%`) | 0 | **0** |

Per table: `Lead` 9, `BatchRecipientStep` 8, `EmailLog` 7, `BatchStep` 5,
`Notification` 5, `SenderAccount` 5, `ActivityLog` 4, `CampaignLead` 4,
`EmailTemplate` 4, `BrandMembership` 4, `Brand` 4, `SendWorkItem` 3,
`BatchRecipient` 3, `LeadReply` 3, `Campaign` 3, `OutreachBatch` 3,
`BatchApproval` 2, `FollowUpSequence` 2, `SenderDayUsage` 2, `Workspace` 2,
`FollowUp` 1, `LeadImportPreview` 1, `EmailSuppression` 1, `User` 5.

**The seed data is retained**, deliberately: §11's Phase 8C checklist needs a
seeded database, and no documentation requires cleanup. The seed prints
well-known development login strings for its `.invalid` accounts; **those are not
reproduced here or in any report.**

### 0C.8 Final database verification

| Check | Expected | Actual |
| --- | --- | --- |
| Application tables | 31 | **31** ✅ |
| Enums | 15 | **15** ✅ |
| Applied migrations, all healthy | 3 | **3** ✅ |
| Ledger checksums match committed files | all | **all 3** ✅ |
| Failed or rolled-back migrations | 0 | **0** ✅ |
| Baseline and index migration files unchanged | yes | **byte-identical** ✅ |
| Tables with RLS | 31 | **31** ✅ |
| Tables without RLS | 0 | **0** ✅ |
| Policies | 60 | **60** ✅ |
| `anon` / `authenticated` / `PUBLIC` table grants | 0 | **0** ✅ |
| Default privileges exposing future tables | none | **none** ✅ |
| Auth users | unchanged | **1** ✅ |
| Storage objects | unchanged | **0** ✅ |
| Extensions | unchanged | **5** ✅ |
| Event triggers | unchanged | **7** ✅ |
| Tables/sequences owned by a restricted role | 0 | **0** ✅ |
| Restricted-role memberships | 0 | **0** ✅ |
| `SECURITY DEFINER` views | 0 | **0** ✅ |
| Probe / test objects remaining | 0 | **0** ✅ |
| Grant-surface fingerprint vs Phase 8A | identical | **`2dfc6134…` identical** ✅ |

The fingerprint covering every table grant, policy body, ownership, per-table RLS
flag, role attribute, extension and event trigger is **unchanged from Phase 8A**.
That is the expected result: the migration altered *default* privileges for future
objects, which is not part of that surface, and nothing else about grants or
policies moved.

One lock row from an earlier interrupted suite run was found during verification
and removed, and `tests/db/worker-permissions.test.ts` gained an `after` hook so
the gap cannot recur.

### 0C.9 Static verification

```
npm run typecheck → 0 errors
npm run lint      → 0 warnings, 0 errors
npm run test:unit → 276 tests, 276 pass, 0 fail   (258 → 276)
npm run test:db   → 62 tests,  62 pass,  0 fail   (new)
git diff --check  → clean (CRLF notices only)
```

The 18 new unit tests are the two-client boundary suite. No existing assertion
was weakened, skipped or removed. No production build was run: no change affects
the build surface beyond code already covered by typecheck and both suites. No
browser automation ran.

### 0C.10 Remaining gates

**Hosted advisors — still denied.** Unchanged from §0B.12: the Supabase connector
returns `You do not have permission to perform this action` for both the security
and performance advisors. An external gate outside this repository's control, and
**not** satisfied by the manual catalog checks reported separately.

**Phase 8C — manual browser testing.** Prerequisites are now met: the schema is
migrated, the seed fixture is in place, and the runtime connects as
`outreach_app`. The checklist is §11. Not started. It needs a running app and a
human; nothing in Phase 8B exercised a browser, a page or a route handler
end-to-end.

**Provider gates — untouched.** No provider credential was read, validated or
used in this phase. No email was sent. Brevo and Resend integration, webhook
registration, deliverability and inbound reply handling are all unverified
against a real provider, and `EMAIL_DELIVERY_ENABLED` has never been true.

**Worker runtime — code path now correct, still never started.** The worker uses
its own credential and its lock works without `DELETE`, but **no worker or cron
has ever run**. `BACKGROUND_JOBS_ENABLED` has never been true. Before enabling
it: run the real job bodies against the seeded fixture under worker identity and
confirm the grant surface covers every query they actually make — the traced set
is covered, but tracing is not execution.

**Deployment — unverified.** No deployment, no push, no production build, no
environment other than this local one.

**Platform residue.** `supabase_admin`'s default ACL on `public` still names
`anon` and `authenticated` (§0C.4). It cannot be altered by `postgres` and
affects only platform-created objects.

**Schema item for consideration.** `LeadReply.emailLogId` is not brand-constrained
at the database level (§0C.6). Currently enforced by the backend; a composite FK
would make it structural.

### 0C.11 Safety confirmation for Phase 8B

- No `.env` value reached output. Only variable names, role names, ports,
  SQLSTATEs, counts and boolean classifications. Every database error in the test
  helpers and operator scripts passes through a redactor that strips each URL,
  password, username and hostname, then any residual DSN-, host- or IP-shaped
  text.
- **One deviation, recorded rather than glossed:** the Prisma CLI's own startup
  banner printed the pooler host during `migrate deploy`. No credential
  (username or password) was exposed, nothing was written to a file or commit,
  and subsequent Prisma output was filtered. It is noted here because it was
  tool output rather than something this phase chose to print.
- `.env` was never edited, copied, printed or committed. Capability controls were
  raised **only** as command-scoped prefixes on the migration and seed child
  processes, and in the database test process; `.env` was re-read after each and
  every control is still `false`.
- No URL was placed in a command-line argument.
- **No provider call, no email, no webhook registration.** Provider credentials
  were left unread.
- No worker, scheduler or cron was started. No browser automation. No deployment.
  No Git push.
- The seed ran exactly once, behind both guards, and writes only RFC-reserved
  unroutable addresses.
- Test fixtures are namespaced and cleaned by prefix; **no table was truncated**
  and no seeded or pre-existing row was deleted.
- Two applied migrations were not edited; the third was committed before being
  applied and its ledger checksum matches the committed file.
- `migrate resolve`, `migrate dev`, `migrate reset`, `db push` and `db pull` were
  not used.
- No Supabase Auth user, Storage object, Vault secret, extension or platform
  object was created, altered or displayed.
- **The system is not production-ready.** Phase 8C, provider testing, hosted
  advisors and deployment verification all remain outstanding.

---

## 0D. Phase 8B authentication closure check — 2026-09-12

Starting commit `ac3f06f`, clean tree. Triggered by a contradiction in the Phase
8B report, which described the session-race tests as "rewritten against the real
`sessionsValidFrom` mechanism". The authoritative design uses the integer
`User.sessionVersion`, so that sentence described the wrong mechanism as the
authority.

**Result: the production implementation was never wrong. The report wording and
two Phase 8B tests were.** No authentication code path was changed.

### 0D.1 What was wrong, precisely

| Artefact | Status |
| --- | --- |
| Production credential paths | **correct** — `sessionVersion` throughout, traced below |
| Phase 8B report / §0C.6 wording | **wrong** — named `sessionsValidFrom` as the validation mechanism |
| `tests/db/concurrency.test.ts` session races | **wrong** — their liveness predicate compared `RefreshToken.createdAt` against `sessionsValidFrom`, so they validated timestamp revocation, the rejected design |
| `app/api/auth/refresh/route.ts` comment | **stale** — claimed `sessionsValidFrom` is re-read in the transaction; the code re-reads `sessionVersion` |
| `lib/auth/session.ts` comment | **stale** — claimed callers compare `createdAt` with `sessionsValidFrom`; no caller reads `createdAt` at all |
| `tests/db/integration.test.ts` session test | **misleading name** — "invalidates older sessions" while only asserting the column incremented |

This was a real test defect, not only cosmetics: two tests would have continued
to pass if production had been switched to timestamp authorization, which is the
failure mode they were supposed to guard.

### 0D.2 Every credential-issuing and credential-checking path traced

| Path | File | Behaviour confirmed from code |
| --- | --- | --- |
| Access-token creation | `lib/auth/jwt.ts` → `generateAccessToken` | Signs `{userId, workspaceId, email, sv}`; `sv` is a required number in the payload type |
| Refresh-token creation | `lib/auth/jwt.ts` → `generateRefreshToken` | Signs `{userId, sv}` |
| Access verification | `verifyAccessToken` | Verifies signature, then **`if (!Number.isInteger(decoded?.sv)) return null`** — a missing or non-integer claim is refused outright, never treated as current |
| Refresh verification | `verifyRefreshToken` | Same integer guard |
| Login | `app/api/auth/login/route.ts` | Reads `passwordHash` and `sessionVersion` in the **same row read**, then stamps both tokens with that version — so a reset committing after the read leaves the new credential carrying the old generation, rejected on its first request |
| Registration + auto sign-in | `app/api/auth/register/route.ts` | Stamps both tokens with the new user's `sessionVersion` (column default 0) |
| Refresh rotation | `app/api/auth/refresh/route.ts` | Four checks: JWT signature + integer `sv`; the refresh row exists and is unexpired; the user exists; `jwtPayload.sv !== user.sessionVersion` → 401. Then, **inside one transaction**: a conditional `deleteMany` on the exact token (must consume exactly 1), a **re-read of `sessionVersion`** compared again to `jwtPayload.sv`, and only then a replacement pair stamped with the version confirmed in that transaction |
| Authenticated API authorization | `lib/auth/withAuth.ts` → `withAuth` | Database-backed: reads `sessionVersion` for `payload.userId`, and `payload.sv !== account.sessionVersion` → 401 plus a cleared `access_token` cookie. This is the check every authenticated route passes through |
| Password reset | `app/api/auth/reset-password/route.ts` | One transaction: conditional token consumption (`updateMany` on `resetToken` + unexpired, so two concurrent submissions cannot both win), `passwordHash` update, **`sessionVersion: { increment: 1 }`**, and `refreshToken.deleteMany` for the owner |
| Logout | `app/api/auth/logout/route.ts` | Deletes the presented refresh row and clears the access, refresh and CSRF cookies |
| Full revocation | `lib/auth/session.ts` → `revokeAllSessions` | One transaction: increment `sessionVersion`, stamp `sessionsValidFrom`, delete every refresh row for the user |
| Edge middleware | `middleware.ts` | `jwtVerify` signature check only — no database, no `sv` comparison. Its `matcher` lists **page routes only** (`/`, `/login`, `/dashboard/:path*`, …) and **no `/api/*` path**, so it cannot be and is not the API authorization boundary |

`iat` appears nowhere outside type declarations in `lib/auth/jwt.ts`. It is never
read for an authorization decision. A repository-wide search for `sessionVersion`,
`sessionsValidFrom`, `sv`, the token issuers and `iat` found no other credential
path.

### 0D.3 The exact role of `sessionVersion`

**The single authority for credential validity.** A non-negative integer
(`User_sessionVersion_nonnegative` CHECK, default 0) that only ever increases.
Every access and refresh credential records the generation it was minted under;
every authenticated request and every rotation honours a credential only while
that recorded generation still equals the stored one.

Two properties worth stating because they are what the design buys:

- **Same-second revocation works.** A credential minted in the same clock second
  as the reset meant to kill it is indistinguishable by `iat` or by any stamped
  timestamp, and trivially distinguishable by version.
- **A negative `sv` is unmatchable.** `Number.isInteger(-1)` is true, so the claim
  parser admits it; it is refused because the stored column cannot be negative.
  The claim guard and the CHECK constraint close that together — neither alone.

### 0D.4 The exact remaining role of `sessionsValidFrom`

**Informational only. Never an authorization input.** A nullable timestamp
recording when a user's sessions were last revoked, useful to a human reading a
row. It is written by `revokeAllSessions` and by the reset handler, and it appears
in exactly one query predicate — the reset handler's `findFirst` that re-identifies
the row it just updated — which is a **lookup key, not a validity test**.

Verified by a test that sets `sessionsValidFrom` far in the **future** while the
credential's `sv` matches the current generation, and asserts the request is still
authorized. A timestamp-based check would reject that request; the version-based
one must accept it, because no revocation has occurred.

It is **retained in the schema** as the brief requires. Removing it would need a
migration and would discard useful diagnostic data, and this pass applied none.
The schema comment already documents the split
(`prisma/schema.prisma`: "This integer is the authority. `sessionsValidFrom` below
is retained only …"), as does `docs/archive/PHASE_5_BACKEND.md`.

### 0D.5 What the tests now prove, and where each boundary lies

Three layers, with the boundary between them stated so no layer is credited with
another's coverage.

**1. Claim and rule level — `tests/unit/backend-revocation.test.ts` (unchanged).**
Uses the real `lib/auth/jwt` for claim rejection (missing `sv`, non-integer `sv`,
round-trip) and a local `authorized()` helper mirroring the comparison for the
rule cases. **Boundary: the comparison cases do not run the real handler**, which
is exactly the gap the next file closes. No assertion here was weakened.

**2. Handler level — `tests/unit/session-version-boundary.test.ts` (new, 11
tests).** Drives the **real `withAuth`** over a fake database with real signed
tokens, asserting the HTTP status it returns.

| Case | Expected | Result |
| --- | --- | --- |
| Credential at the current generation | 200 | pass |
| No credential | 401 | pass |
| Pre-reset access token after the generation advances | 401 | pass |
| Token minted in the same second as the reset | 401 | pass |
| Credential issued after the reset, at the new generation | 200 | pass |
| Another user's credential after someone else's reset | 200 | pass |
| Missing `sv` | 401 | pass |
| Non-integer `sv` (`'not-a-number'`, `1.5`, `null`) | 401 | pass |
| **Negative `sv`** | 401 | pass |
| Token for a user that no longer exists | 401 | pass |
| `sessionsValidFrom` set in the future, `sv` current | 200 | pass |

The happy-path 200 is load-bearing: it proves the handler really executed and the
lookup succeeded, so the 401s mean a refusal rather than a broken harness.
**Boundary: a fake database and no real concurrency.**

**3. Contended, real-database level — `tests/db/concurrency.test.ts` (repaired).**
Real separate connections, barrier-released, no sleeps. The session races now use
**real signed refresh tokens** and a liveness predicate assembled from the same
three checks the refresh route performs — row exists, unexpired, and
`decoded.sv === User.sessionVersion`.

| Race | Invariant | Result |
| --- | --- | --- |
| Reset vs refresh rotation | the pre-reset credential is dead in either order, and any replacement minted under the superseded generation is dead too | pass |
| Credential issued while a reset lands | a credential stamped with a superseded generation is never live; one stamped with the current generation legitimately is | pass |
| Same-second reset | the credential is dead even though issue time and revocation stamp fall in the same second | pass |
| Reset one user | another user's credential stays live | pass |

**Boundary: no HTTP handler runs here.** Claim-level rejection and status codes
are layer 2's job; this layer is about ordering under real contention.

**4. Column level — `tests/db/integration.test.ts` (renamed and tightened).** The
test formerly called "bumping sessionVersion is visible immediately and
invalidates older sessions" asserted only that the column incremented, which is
not invalidation. It is now "a reset advances sessionVersion, which is what
invalidates older credentials", states its own scope, and asserts the matching
rule against the real before/after values.

### 0D.6 Changes made

Production authentication logic: **none**. Only comments, tests and documentation.

| File | Change |
| --- | --- |
| `tests/unit/session-version-boundary.test.ts` | **new** — 11 handler-boundary tests |
| `tests/db/concurrency.test.ts` | session races repaired to test `sessionVersion` with real tokens; same-second and bystander cases added |
| `tests/db/integration.test.ts` | session test renamed, scoped and tightened |
| `app/api/auth/refresh/route.ts` | comment corrected: `sessionVersion`, not `sessionsValidFrom`, is re-read in the transaction |
| `lib/auth/session.ts` | comment corrected: `createdAt` is diagnostic; no caller authorizes with it |
| `docs/archive/PHASE_8_RUNTIME_AND_INTEGRATION.md` | §0C.6 passage corrected; this section added |

No assertion was weakened, skipped or removed, and the same-second case was not
reintroduced as an exception anywhere — it is asserted as a refusal at two layers.

### 0D.7 Safety confirmation for this pass

- No migration created, edited or applied. No `db push`, `db pull`,
  `migrate resolve`, `migrate dev` or `migrate reset`.
- **No seed run and no reseed.** The Phase 8C fictional seed data was not
  modified: row totals were re-counted read-only before and after and are
  unchanged. Test fixtures remain `P8B_`-prefixed and are cleaned by prefix only.
- No `.env` value read or printed. All operational flags remain `false`.
- No provider contacted, no email sent, no worker or cron started, no browser
  automation, no deployment, no push.
- The deferred `LeadReply.emailLogId` composite-FK item was not touched.
- Authentication was not redesigned; `sessionsValidFrom` was not removed from the
  schema.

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

> **Done — see §0C.6 and §0C.7.** The seed ran, and the integration and
> concurrency work below was carried out against the real database. This
> section is the plan Phase 8A wrote; §0C is the result.

Not run at the time of writing. Gated behind Phase 8A by design, and the gate
did not pass.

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
7. ~~**`WORKER_DATABASE_URL` authenticates, but nothing uses it.**~~ **Fixed in
   §0C.2** — jobs now run as `outreach_worker` through an ambient identity. What
   remains is that **no worker has ever been started**: the code path is correct
   and tested, but `BACKGROUND_JOBS_ENABLED` has never been true (§0C.10).
8. ~~**The worker cannot release a job lock.**~~ **Fixed in §0C.3** — the lock is
   now INSERT/UPDATE only and needs no `DELETE` grant.
9. ~~**Default privileges will auto-grant future tables to the browser roles.**~~
   **Fixed in §0C.4** by migration `20260912120000_revoke_default_browser_grants`,
   for the `postgres` grantor. `supabase_admin`'s identical default ACL remains
   and cannot be altered by `postgres` — platform residue, recorded in §0C.4.
10. ~~**Both restricted URLs are on port 5432, not 6543.**~~ **Corrected by the
    operator and re-verified in §0C.1**, where transaction pooling is proved
    behaviourally. Note that `inet_server_port()` was a bad measurement: it
    reports the backend port behind the pooler, not the endpoint dialled.
11. **`LeadReply.emailLogId` is not brand-constrained by the database.** The lead
    link is a composite FK, but the EmailLog link is single-column, so cross-brand
    attribution is prevented by `lib/server/replies.ts` rather than structurally
    (§0C.6).
12. **The seed is not idempotent.** It uses `create` throughout and no `upsert`,
    so a second run fails on unique constraints rather than duplicating (§0C.7).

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
