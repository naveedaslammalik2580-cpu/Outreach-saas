# Phase 9 — relocation to a new Supabase project

Moving the application's database from the original Supabase project to a new one
in Mumbai, and rebuilding the schema and security posture there from the
committed artefacts alone.

**Phase 9A (provisioning) and Phase 9B (schema + security) are COMPLETE. The new
project is not yet in use by the application**: the two runtime connection
variables still point at the old project, and the restricted roles are still
`NOLOGIN` by design. See §6 for exactly what remains.

| | |
| --- | --- |
| Source project | `pshgednlxgrrsbyqvagl` — `ap-southeast-2` (Sydney) |
| Target project | `cmjlrzmoqmlhnbynhshb` — `ap-south-1` (Mumbai) |
| Target PostgreSQL | 17.6 |
| Repository commit | `797f483` — clean working tree, no source change in this phase |
| Date | 2026-09-12 |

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

`prisma/sql/phase7/02_supabase_security.sql` applied **once**, unmodified.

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
concurrency evidence in `docs/PHASE_8_RUNTIME_AND_INTEGRATION.md` was gathered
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
