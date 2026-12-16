# Phase 9 — relocation to a new Supabase project

Moving the application's database from the original Supabase project to a new one
in Mumbai, and rebuilding the schema and security posture there from the
committed artefacts alone.

**Phase 9 is COMPLETE — 9A provisioning, 9B schema + security, 9C runtime
verification.** All four connections authenticate as their intended roles against
Mumbai, the live permission matrix is clean, 40/40 fresh connections succeed, all
64 real-database tests pass, the fictional fixture is seeded and intact, and route
latency is up to 28× better than the original Sydney configuration.

**Read §9 for the final state.** §8 is the attempt that stopped on a placeholder
hostname, kept because the blocker recurred three times across Phase 9 and the
pattern is worth remembering. Phase 8C manual browser testing is the next step and
has not started; the Sydney project is still live and was not deleted.

| | |
| --- | --- |
| Source project | `pshgednlxgrrsbyqvagl` — `ap-southeast-2` (Sydney) |
| Target project | `cmjlrzmoqmlhnbynhshb` — `ap-south-1` (Mumbai) |
| Target PostgreSQL | 17.6 |
| Repository commit | `797f483` — clean working tree, no source change in this phase |
| Phase 9B date | 2026-09-12 |
| Phase 9C date | 2026-09-13 — complete, see §9 |

Nothing in this phase created, edited, resolved or reset a migration. The schema
was rebuilt by replaying the three already-committed migrations, so the new
project's ledger checksums are identical to the old project's.

---

## 1. Why the database moved

Latency. Phase 8B measured a ~1.5 s round trip to the Sydney project's
transaction pooler and ~300 ms to its session pooler, against a ~598 ms raw TCP
connect — the link itself was the dominant cost of every request, and no amount
of query tuning could recover it. The `perf` pass at `797f483` removed the
duplicate reads that multiplied that latency; relocating to Mumbai addresses the
per-round-trip cost itself.

## 2. The password-encoding blocker, and what it cost

The first Phase 9B attempt **stopped before touching the database**. `DIRECT_URL`
and `MIGRATION_DATABASE_URL` were present and structurally sound — correct
scheme, exactly one `@`, no whitespace, no leftover placeholders, a database path
segment — but both failed URL parsing, and Prisma refused them with *"The
provided database string is invalid. Error parsing connection string"*.

The cause was a database password containing at least one character that must be
percent-encoded in a URL. Percent-encoding the password segment in memory made
both strings parse and authenticate immediately, which confirmed the diagnosis
without changing anything.

That in-memory repair was **deliberately not used to apply migrations.** Writing
DDL to a production-bound database through a connection string the tooling had
silently rewritten would have hidden a real configuration defect, and the next
`npm run db:migrate:deploy` would have failed identically. The phase reported
`BLOCKED` with the one-line fix instead. The operator then rotated the password
and corrected both variables, and this run proceeded normally.

`.env.example` already warns to percent-encode special characters in a password.
That warning is load-bearing; this is the second time in the project's history
that a placeholder or encoding defect in a connection string has stopped a phase
at the gate.

## 3. One endpoint of the target pooler does not serve Postgres

Worth recording because it will be encountered again.

The target pooler hostname resolves to **two** addresses. One of them accepts TCP
but does not complete a Postgres connection; the other works. DNS round-robins
between them, so **roughly 30% of new connections fail** with *"Can't reach
database server"*:

| Probe | Result |
| --- | --- |
| DNS resolution | 2 records, IPv4 |
| TCP connect, 3 attempts | open every time (163–1467 ms) |
| Postgres connect per endpoint | endpoint #1 **fails**, endpoint #2 succeeds |
| New connections via hostname, 10 attempts | **7 succeeded, 3 failed** |
| Queries on one established connection, 20 | **20 / 20 succeeded** |

The shape of that result is what made the migration safe to attempt. The failure
is confined to the initial connect; once a connection is established it is
completely stable. `prisma migrate deploy` opens one connection and runs every
migration on it, so the only exposure is at connect time — and a failed connect
aborts before any migration begins, leaving nothing half-applied. A mid-migration
drop, which would have left a failed ledger entry needing `migrate resolve`
(forbidden in this phase), never became a risk.

In practice the migration connected on its first attempt. Read-only verification
scripts retry the connect up to six times for the same reason.

## 4. Schema rebuild

Applied through `npm run db:migrate:deploy`, which routes via
`scripts/require-capability.cjs` and then `scripts/with-migration-url.cjs` — so
`MIGRATION_DATABASE_URL` supplied the connection and the wrapper confirmed
`role=postgres` before Prisma ran. `DATABASE_OPERATIONS_ENABLED` was raised for
that child process only; `.env` was not edited.

All three migrations applied in one run, and **every ledger checksum equals the
SHA-256 of the committed file**:

| Migration | Checksum (ledger == committed file) | Steps | Rolled back |
| --- | --- | --- | --- |
| `20260909120000_baseline_empty_application_schema` | `4d7468fe…cd070` | 1 | no |
| `20260910090000_add_runtime_fk_indexes` | `28184b74…4aae2` | 1 | no |
| `20260912120000_revoke_default_browser_grants` | `fc71c8c8…e0290` | 1 | no |

### An intermediate state worth understanding

Immediately after the migrations and **before** the Phase 7 security script, the
new project reported **448 browser-role grants** and **0 policies**. That is
expected, not drift.

`20260912120000_revoke_default_browser_grants` alters *default* privileges for
**future** objects. The 31 tables were created by the baseline migration earlier
in the same run, so they inherited the default ACL that was still in force at
that moment — which on a stock Supabase project grants `anon` and
`authenticated` effectively everything. Revoking those grants on objects that
already exist is the job of `02_supabase_security.sql`, which is why the two have
to be applied in that order. The new project therefore passed through the same
state the old one did, and §5 closed it.

## 5. Security posture applied

`docs/archive/phase7-sql/02_supabase_security.sql` applied **once**, unmodified.

| | |
| --- | --- |
| Script SHA-256 | `20af668ce2757a9c5391bbbb3dc1636ba5d2297b33b49435ae77f2fde3de64bc` |
| Top-level statements replayed | 9 — five `DO` blocks, two `GRANT`s, one `DROP POLICY`, one `CREATE POLICY` |

How it had to be applied, because this matters if it is ever run again: the file
carries its own `BEGIN; … COMMIT;`, intended for `psql`, and no `psql` is
available here. Sending the whole file through Prisma fails with
`42601 cannot insert multiple commands into a prepared statement` — Prisma sends
raw SQL as a prepared statement — and **nothing is applied** when it does. The
script was therefore split into individual statements with a dollar-quote-aware
parser (a naive split on `;` would cut the five `DO $$ … $$` blocks apart) and
replayed in order inside one Prisma transaction, with the file's own
`BEGIN`/`COMMIT` dropped because Prisma opens the transaction itself. Balanced
dollar-quoting was asserted on every `DO` block before execution, and the
all-or-nothing semantics the file asks for were preserved.

### Verification — every gate met

| Check | Expected | Actual |
| --- | --- | --- |
| Application tables | 31 | **31** ✅ |
| Enums | 15 | **15** ✅ |
| Applied migrations, all healthy | 3 | **3** ✅ |
| Ledger checksums match committed files | all | **all 3** ✅ |
| Tables with RLS enabled | 31 | **31** ✅ |
| Tables missing RLS | 0 | **0** ✅ |
| Policies | 60 | **60** ✅ |
| `anon` / `authenticated` / `PUBLIC` table grants | 0 | **0** ✅ |
| `outreach_app` present, `NOLOGIN` | yes | **yes** ✅ |
| `outreach_worker` present, `NOLOGIN` | yes | **yes** ✅ |

Both restricted roles also carry no `SUPERUSER`, `CREATEDB`, `CREATEROLE`,
`REPLICATION` or `BYPASSRLS`.

### Grant surface, identical to the source project

| Role | Privileges in `public` |
| --- | --- |
| `outreach_app` | SELECT, INSERT, UPDATE, DELETE on all **31** tables |
| `outreach_worker` | SELECT on **28**, INSERT/UPDATE on **15**, **DELETE on 0** |

`outreach_worker` cannot reach `RefreshToken` at all (SELECT and INSERT both
false). Neither role owns any table or sequence, neither has `CREATE` on
`public`, and both have `USAGE` on it. Default privileges for `postgres` in
`public` name neither `anon` nor `authenticated` for tables, sequences or
functions.

Final data state: **3 ledger rows, 0 application rows, 0 Auth users.** Extensions
(5) and event triggers (7) are the Supabase defaults, untouched.

## 6. What remains before the application can use Mumbai

In order. None of it was done in this phase.

**1. Enable `LOGIN` on the two restricted roles.** They exist and are correctly
`NOLOGIN`, so nothing can authenticate as them yet. Two statements, run from the
Supabase SQL editor with operator-generated passwords:

```sql
ALTER ROLE outreach_app    WITH LOGIN PASSWORD '<generated-app-password>';
ALTER ROLE outreach_worker WITH LOGIN PASSWORD '<generated-worker-password>';
```

Use two distinct passwords, neither reusing the `postgres` one. Never commit them
and never paste them into a conversation.

**2. Repoint the runtime variables.** `DATABASE_URL` and `WORKER_DATABASE_URL`
still target the **old** project — verified during this phase: their project ref
does not match the target and their region label is still `ap-southeast-2`. They
must be rebuilt against `cmjlrzmoqmlhnbynhshb`, as `outreach_app` and
`outreach_worker` respectively.

**Percent-encode the passwords** when doing so. That is the exact defect that
blocked the first attempt at this phase (§2), and it applies to these two
variables just as much as to the owner ones.

On pooler port: Phase 8B's measurements on the old project found session mode
(5432) roughly 5× faster than transaction mode (6543) for this long-lived Next.js
server, and the `perf` pass at `797f483` was measured with 5432 and
`connection_limit=5`. The same choice is the sensible starting point here, to be
re-measured against Mumbai rather than assumed.

**3. Seed, if Phase 8C testing is to continue.** The new project holds zero
application rows. The fictional fixture from Phase 8B exists only on the old
project.

**4. Re-run the Phase 8B real-database suites** (`npm run test:db`) against the
new project once the restricted roles can log in. The worker-permission and
concurrency evidence in `docs/archive/PHASE_8_RUNTIME_AND_INTEGRATION.md` was gathered
against Sydney and does not transfer automatically.

**5. Hosted advisors** remain an open external gate — the Supabase connector
denied both the security and performance advisors throughout Phase 8, and nothing
in this phase changed that.

## 7. Confirmation

- No migration was created, edited, resolved or reset. The three applied files
  are byte-identical to the committed ones and their ledger checksums match.
- No seed ran. No role password was set. No source file was changed, so
  typecheck, lint and the unit suite were not re-run — they passed at `797f483`
  (287/287) and nothing in this phase touches them.
- `.env` was never edited, printed or committed. Connection values were read only
  inside short-lived verification processes, and every diagnostic scrubbed DSNs,
  `*.supabase.*` hostnames and IP addresses before printing. One earlier
  diagnostic redacted DSNs but not hostnames and briefly echoed a pooler
  hostname to the terminal; the redaction was corrected and nothing reached a
  file or a commit.
- All operational flags remain `false` in `.env`.
  `DATABASE_OPERATIONS_ENABLED` was raised for the migration child process only.
- No application server was started, no provider contacted, no email sent, no
  worker or cron run, no browser automation, no deployment, no push.
- The source project `pshgednlxgrrsbyqvagl` was not modified or contacted in this
  phase.
- **The application is not production-ready and is not yet pointed at Mumbai.**
---

## 8. Phase 9C first attempt — 2026-09-13 — blocked on a placeholder runtime hostname

> **Resolved in §9.** The operator replaced the placeholder host and the phase
> completed. Kept because this was the third connection-string defect to stop a
> Phase 9 step, and because §8.3–§8.6 record verification that still stands.

Starting commit `75882ea`, clean tree. The operator enabled `LOGIN` on both
restricted roles and repointed the two runtime variables.

**The roles are ready and the schema is verified unchanged. The phase is blocked
because `DATABASE_URL` and `WORKER_DATABASE_URL` contain a placeholder token
where the hostname belongs**, so nothing can connect as `outreach_app` or
`outreach_worker` and the live permission, concurrency and route-latency work
cannot run.

### 8.1 The blocker

Both runtime hostnames fail DNS resolution with `ENOTFOUND`. Structural
comparison against the working owner host, emitting no values:

| Property | runtime hosts (`DATABASE_URL`, `WORKER_DATABASE_URL`) | owner host (known good) |
| --- | --- | --- |
| DNS label count | **1** | 4 |
| Ends with `supabase.com` | **no** | yes |
| Contains a region token | **no** | yes (`ap-south-1`) |
| Contains an underscore | **yes** | no |
| Contains `pooler` as text | yes | yes |
| DNS resolution | **`ENOTFOUND`** | resolves, 2 records |

A single label containing an underscore cannot be a public hostname. The two
runtime hosts are identical to each other and differ from the owner host, which
is the signature of a template token copied in place of the real value — the same
defect that blocked Phase 8A on the Sydney project.

Everything *else* about those two URLs is correct: role `outreach_app` /
`outreach_worker`, project ref `cmjlrzmoqmlhnbynhshb`, port 5432, `sslmode` and
`connection_limit` present.

**Fix:** replace the placeholder host in both with the hostname already working in
`DIRECT_URL` / `MIGRATION_DATABASE_URL`, keeping the `outreach_app.<ref>` and
`outreach_worker.<ref>` usernames. Percent-encode the passwords — §2's lesson
applies to these two variables as well.

Per this phase's own instruction, **no hostname or connection mode was
substituted** to work around it. One consequence worth stating plainly: because
the restricted connections were never opened, **the two role passwords remain
unverified.** Fixing the hostname may reveal a second, separate credential
problem.

### 8.2 Connection identity — owner confirmed, runtime blocked

| Variable | URL role | Ref | Host | Live `current_user` |
| --- | --- | --- | --- | --- |
| `DIRECT_URL` | `postgres` | matches | pooler, resolves | **`postgres`** ✅ |
| `MIGRATION_DATABASE_URL` | `postgres` | matches | pooler, resolves | **`postgres`** ✅ |
| `DATABASE_URL` | `outreach_app` | matches | **placeholder, `ENOTFOUND`** | **could not connect** ❌ |
| `WORKER_DATABASE_URL` | `outreach_worker` | matches | **placeholder, `ENOTFOUND`** | **could not connect** ❌ |

All four target Mumbai. PostgreSQL 17.6.

### 8.3 Role attributes — LOGIN now enabled, nothing else widened

Re-read from `pg_roles`:

| Role | LOGIN | SUPERUSER | CREATEDB | CREATEROLE | REPLICATION | BYPASSRLS |
| --- | --- | --- | --- | --- | --- | --- |
| `outreach_app` | **true** ✅ | false | false | false | false | false |
| `outreach_worker` | **true** ✅ | false | false | false | false | false |

Enabling `LOGIN` granted nothing else, which is the property that matters.

### 8.4 Schema and security unchanged (§4 of the brief)

| Check | Expected | Actual |
| --- | --- | --- |
| Application tables | 31 | **31** ✅ |
| Enums | 15 | **15** ✅ |
| Healthy migration entries | 3 | **3** ✅ |
| Ledger checksums vs committed files | all match | **all 3 match** ✅ |
| Tables with RLS / missing RLS | 31 / 0 | **31 / 0** ✅ |
| Policies | 60 | **60** ✅ |
| `anon` / `authenticated` / `PUBLIC` grants | 0 | **0** ✅ |

Grant surface, read from the catalog through the owner connection:
`outreach_app` holds SELECT/INSERT/UPDATE/DELETE on all 31 tables;
`outreach_worker` holds SELECT on 28 and INSERT/UPDATE on 15, **DELETE on none**,
and cannot reach `RefreshToken`. Neither role owns an object, neither can `CREATE`
in `public`, both have `USAGE`. Default privileges name neither browser role.

**This is catalog-level evidence, not a live permission matrix.** It proves the
grants exist as intended; it does not prove a restricted role can authenticate and
be refused in practice, which is what §8.7 still owes.

### 8.5 Seed — applied once

Run once through the established guards, both raised for the seed child process
only; `.env` re-read afterwards with all six flags still `false`. The seed
resolved its connection through the privileged fallback
(`SEED_DATABASE_URL` unset → `MIGRATION_DATABASE_URL`) and logged only the
variable name.

| | Before | After |
| --- | --- | --- |
| Application rows | 0 | **90** |
| Ledger rows | 3 | 3 |

Two workspaces, 4 brands, 5 users, 7 leads including one normalized address owned
by three different people, 3 terminal work items, and the uncertain send whose
reserved capacity stays held. Every address is RFC-reserved and unroutable;
nothing in the fixture is dispatchable. Row total matches the Sydney fixture
exactly. The seed remains **single-shot** — `create` throughout, no `upsert` — so
a second run fails on unique constraints rather than duplicating.

### 8.6 Mumbai latency — the move is vindicated

Warmed, median of repeated runs, through the owner session connection:

| Measurement | Sydney (Phase 8B / perf) | **Mumbai** | Change |
| --- | --- | --- | --- |
| Raw TCP connect | ~598 ms | **189 ms** | 3.2× faster |
| Warmed `SELECT 1`, session pooler | ~287–314 ms | **118 ms** | **2.6× faster** |
| Warmed `SELECT 1`, transaction pooler | ~1457–1546 ms | n/a | — |
| `COUNT(*)` on `User` | — | **100 ms** | — |
| Two-table `JOIN` | — | **112 ms** | — |

Against Sydney's *transaction* pooler — what the application was actually
configured with before the `perf` pass — this is roughly **13× faster per query**.
Occasional spikes to 334–946 ms appeared in every series, so the link is faster
but not perfectly smooth; worth re-checking under load.

**Key-route latency was not measured.** Those figures need the application running
against `DATABASE_URL`, which cannot connect.

### 8.7 Not done, and why

| Brief item | Status |
| --- | --- |
| §2 full app/worker permission matrix, live | **blocked** — needs the restricted connections |
| §3 20+ fresh connections per restricted URL | **blocked** — the hostnames do not resolve |
| §6 `npm run test:db` | **blocked** — its suites connect as both restricted roles |
| §7 concurrency on separate connections, no leftover probes | **blocked** — same |
| §8 key-route latency | **blocked** — needs a running app |

On §3 specifically (**since resolved — see §9.2**): the intermittent
initial-connection failure recorded in §3 of this document was measured against the
**owner** pooler host, and at the time was still present there — 2 DNS records, one of which does not complete a Postgres
connection. That remains an open deployment concern for Mumbai independent of the
hostname typo, and the 20-connection test per restricted URL is the right way to
establish whether it affects the runtime roles too. It could not be run.

### 8.8 Static verification

```
npm run typecheck → 0 errors
npm run lint      → 0 warnings, 0 errors
npm run test:unit → 287 tests, 287 pass, 0 fail
npm run test:db   → NOT RUN (blocked, see §8.7)
git diff --check  → clean
```

No source file changed in this phase.

### 8.9 Confirmation

- No applied migration was modified; all three ledger checksums still equal their
  committed files. The Sydney project was not contacted or deleted.
- `.env` was never edited, printed or committed. Connection values were read only
  inside short-lived processes, and every diagnostic scrubbed DSNs, hostnames,
  IPv4/IPv6 addresses, usernames and passwords before printing.
- No hostname or connection mode was substituted to get past the blocker.
- Email delivery, background jobs, providers and deployment stayed disabled. The
  seed's two guards were raised for its child process only and are `false` in
  `.env`.
- No application server was started, no provider contacted, no email sent, no
  worker or cron run, no browser automation, no deployment, no push.
- The restricted role passwords are **unverified** — the connections were never
  opened.
- **The application is still not pointed at a working Mumbai runtime connection.**
---

## 9. Phase 9C completion — 2026-09-13 — COMPLETE

Continued from `6429b0e`, clean tree. The operator replaced the placeholder host
in `DATABASE_URL` and `WORKER_DATABASE_URL` with the real hostname from
`DIRECT_URL`. The seed was **not** re-run; the 90 fictional rows from §8.5 were
already present.

**Phase 9C now passes in full.** Both restricted roles authenticate, the live
permission matrix is clean, 40/40 fresh connections succeeded, all 64 real-database
tests pass, nothing was left behind, and Mumbai route latency is dramatically
better than Sydney.

### 9.1 All four connections authenticate

| Variable | URL role | Ref | Host | Live `current_user` |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | `outreach_app` | matches | pooler, 2 records | **`outreach_app`** ✅ |
| `WORKER_DATABASE_URL` | `outreach_worker` | matches | pooler, 2 records | **`outreach_worker`** ✅ |
| `DIRECT_URL` | `postgres` | matches | pooler, 2 records | **`postgres`** ✅ |
| `MIGRATION_DATABASE_URL` | `postgres` | matches | pooler, 2 records | **`postgres`** ✅ |

All on port 5432 against `cmjlrzmoqmlhnbynhshb`. The role passwords §8.1 flagged
as unverified are now confirmed working — fixing the hostname was the only
outstanding item.

### 9.2 The pooler endpoint problem has cleared

§3 recorded that one of the pooler's two DNS endpoints accepted TCP but never
completed a Postgres connection, failing roughly 30% of new connections. **That is
no longer reproducible.**

| Probe | §3 (2026-09-12) | **Now** |
| --- | --- | --- |
| Endpoint #1, Postgres protocol | **fails** | **OK** |
| Endpoint #2, Postgres protocol | OK | OK |
| Fresh connections, `DATABASE_URL` | — | **20 / 20** ✅ |
| Fresh connections, `WORKER_DATABASE_URL` | — | **20 / 20** ✅ |

Each of the 40 attempts built a new client, ran `SELECT current_user`, asserted the
role, and disconnected — so every one paid a real initial connect and was exposed
to DNS round-robin. Connect-plus-query medians: **834 ms** (`outreach_app`) and
**995 ms** (`worker`), min 749 ms, max 2747 ms. That per-connection cost is the
pooler handshake, which is why the application holds a pooled client rather than
reconnecting per request.

The original failure was almost certainly a transient state shortly after project
provisioning and the password rotation. It is recorded as resolved rather than
deleted, because a pooler endpoint that silently accepts TCP without serving
Postgres is worth recognising quickly if it recurs.

### 9.3 Live permission matrix — 61/61

Run against the live database through the two restricted connections, independent
of the test suite. Every expected denial ran in auto-commit with a `SELECT 1`
liveness probe afterwards, and a `25P02` would have been reported as
INCONCLUSIVE rather than counted as a pass.

```
pass = 61    fail = 0    inconclusive = 0
```

Identical to the Sydney result in Phase 8A §0B. `outreach_app` performs the real
backend reads and is refused all DDL, role, policy, platform and ledger access;
`outreach_worker` is refused `RefreshToken`, `LeadImportPreview`, every secret
`User` column, `SELECT *`, `DELETE` anywhere, writes to read-only tables, all DDL,
and all platform and ledger access. Grant escalation attempts left the privilege
surface hash unchanged.

### 9.4 Real-database suites — 64/64

```
npm run test:db → 64 tests, 64 pass, 0 fail
```

Two more than Sydney's 62, which is expected: the Phase 8B authentication closure
check added the same-second-reset and bystander-credential concurrency tests.

**Concurrency ran on genuinely separate connections**, which the suite proves
rather than assumes. Each contender opens its own `PrismaClient`, connections are
warmed before a barrier releases every participant at once (no sleeps), and the
quota race asserts the contenders held **distinct transaction ids**. A dedicated
test — *"the overlap in the race was real, not sequential"* — verifies the barrier
itself. All 13 concurrency tests passed, including the eight-connection job-lock
race, expired-lock and expired-lease recovery, webhook idempotency, duplicate-lead
insertion, import idempotency, and both password-reset orderings.

### 9.5 No leftovers

| Check | Result |
| --- | --- |
| Probe relations / schemas / roles / policies / columns | **0 / 0 / 0 / 0 / 0** ✅ |
| `JobLock` rows | **0** ✅ |
| `P8B%`-prefixed rows in any table | **0** ✅ |
| Application rows | **90** — the seed fixture, unchanged ✅ |
| Workspaces / users / leads | 2 / 5 / 9 ✅ |
| Ledger rows | 3 ✅ |

The suites create fixtures namespaced `P8B_<run>_` and delete only rows matching
that prefix, table by table in child-before-parent order. Nothing is truncated, so
seeded data cannot be touched — confirmed by the row total being exactly the 90
seeded in §8.5.

### 9.6 Schema and security re-confirmed after the full suite

31 application tables · 15 enums · 3 healthy migrations with **all checksums still
matching the committed files** · 31 RLS tables, 0 missing · 60 policies · **0
browser-role grants**. Both roles retain `LOGIN` with no `SUPERUSER`, `CREATEDB`,
`CREATEROLE`, `REPLICATION` or `BYPASSRLS`.

### 9.7 Warmed route latency — Mumbai versus Sydney

Three warmed runs per route, compilation excluded, against the seeded Mumbai
database. Sydney figures are from Phase 8B and the `perf` pass at `797f483`.

| Route | Sydney, transaction pooler (original) | Sydney, session pooler (after `perf`) | **Mumbai** |
| --- | --- | --- | --- |
| `POST /api/auth/login` | 6.35–6.68 s | 2.04–2.15 s | **0.90–1.52 s** |
| `GET /api/auth/me` | 3.14–3.64 s | 0.29–0.30 s | **0.108–0.150 s** |
| `GET /api/templates` | 5.96–6.58 s | — | **0.31–0.45 s** |
| `GET /api/leads` | — | — | **0.65–0.89 s** |
| `GET /api/notifications/unread-count` | — | — | **0.32–0.36 s** |

`/api/auth/me` is roughly **28× faster** than the original Sydney configuration
and about **2.5× faster** than Sydney after the `perf` fix. `/api/templates`
improved ~15×. Login remains the slowest route by design: bcrypt at cost 12 plus a
database-backed rate-limit transaction, neither of which latency improvements can
remove and neither of which should be weakened.

Underlying database latency, for reference: raw TCP **189 ms**, warmed `SELECT 1`
**118 ms**, `COUNT(*)` **100 ms**, two-table `JOIN` **112 ms**.

### 9.8 Verification summary

```
20 fresh connections, outreach_app    → 20/20 ✅
20 fresh connections, outreach_worker → 20/20 ✅
live permission matrix               → 61 pass, 0 fail, 0 inconclusive ✅
npm run test:db                      → 64 pass, 0 fail ✅
probe/test leftovers                 → none ✅
seed fixture                         → 90 rows intact ✅
```

`typecheck`, `lint` and the unit suite were not re-run in this continuation: no
source file changed, and they passed at `6429b0e` with 287/287.

### 9.9 What remains

Phase 9 is finished. Outstanding items belong to later phases:

- **Phase 8C manual browser testing** against Mumbai. The fixture is seeded and
  the runtime connects, so the §11 checklist in
  `docs/archive/PHASE_8_RUNTIME_AND_INTEGRATION.md` can now run. Not started.
- **Worker runtime** still never started. `BACKGROUND_JOBS_ENABLED` has never been
  true; the worker-scoped client and no-DELETE lock are verified by tests but no
  job has executed.
- **Provider testing** untouched — no credential read, no email sent.
- **Hosted advisors** still an open external gate; the connector denied both
  throughout Phase 8 and nothing here changed that.
- **The Sydney project `pshgednlxgrrsbyqvagl` is still live** and was not
  contacted or deleted in any Phase 9 step. Decommissioning it is a separate,
  deliberate decision — keep it until Phase 8C has passed against Mumbai.
- **Deployment** unverified. No production build, no deploy, no push.

### 9.10 Confirmation

- No migration was created, edited, resolved or reset; all three ledger checksums
  still equal their committed files.
- The seed was **not** re-run. Row total is exactly the 90 from §8.5.
- `.env` was never edited, printed or committed. Connection values were read only
  inside short-lived processes, every diagnostic scrubbed DSNs, hostnames,
  IPv4/IPv6 addresses, usernames and passwords, and the 40-connection test
  reported only role names, counts and timings.
- No hostname or connection mode was substituted at any point in Phase 9.
- Email delivery, background jobs, seeding and external diagnostics stayed
  `false` in `.env`. `DATABASE_OPERATIONS_ENABLED` was raised only for the test
  process and the short-lived dev server used for route timing; that server was
  stopped afterwards and port 3100 is free.
- No provider contacted, no email sent, no worker or cron started, no browser
  automation, no deployment, no push, and the Sydney project untouched.
- **The application is not production-ready.** Phase 8C, provider testing, hosted
  advisors and deployment verification all remain.
