# Phase 8 — full-system audit and cleanup

An exhaustive pass over every tracked file: frontend, backend, database
artifacts, tests, scripts, configuration and documentation.

**Result: the codebase was already in good shape.** The audit removed five dead
modules, four obsolete constants and three unused dependencies, fixed one
configuration defect, and corrected documentation that had drifted badly behind
the architecture. It found **no security or tenant-isolation defect**.

That last point is the most useful output. The brand and owner scoping added in
Phase 6B holds up under a route-by-route re-derivation from source.

| | |
| --- | --- |
| Starting commit | `7d7b894` — clean working tree |
| Tracked files inspected | 340 |
| Files removed | 5 |
| Files changed | 11 |
| Files added | 2 |
| Dependencies removed | 3 |

---

## 1. Inventory

| Area | Files | Notes |
| --- | --- | --- |
| `lib/` | 124 → 119 | Services, data access, auth, mock, workflow |
| `app/` | 114 | 84 API routes + 25 pages + layouts |
| `components/` | 40 | Shared React components |
| `tests/` | 23 | 13 unit specs, 5 browser specs, helpers/fixtures |
| root config | 18 | Next, Prisma, Tailwind, TS, ESLint, CI |
| `prisma/` | 9 | Schema, 2 migrations, 4 Phase 7 SQL scripts, seed |
| `docs/` | 8 → 10 | |
| `scripts/` | 3 | Capability guard + two operator CLIs |
| `middleware/` | 1 | Auth wrapper |

Working tree was clean at `7d7b894`; no unrelated user changes were present.

---

## 2. Method

Three mechanical passes, then manual review of everything they flagged.

1. **Import graph.** Resolved every static import, dynamic import and `require`
   across 312 source files to a tracked path, then listed modules nothing
   imports — excluding framework entry points Next.js loads by path.
2. **Export usage.** For every exported symbol, searched every *other* tracked
   file for the name in any form: import, JSX, string, property access. This
   deliberately over-counts usage, so anything it flags is a strong candidate
   rather than a guess.
3. **Route matrix.** For all 84 API routes, extracted the HTTP methods and
   whether each applies an auth wrapper, a database-backed actor, brand scope,
   owner scope and an admin check.

Each pass was run with a **control** — a symbol known to be used — to prove the
search itself worked before trusting a negative result.

---

## 3. Route → client → service → model matrix

Verified across all 84 API routes.

| Layer | Entry | Enforcement |
| --- | --- | --- |
| Client | `lib/client/*` → `apiRequest` | `brandScopedPath` appends the selected `brandId` to every scoped path; SWR cache keyed by brand |
| Route | `withAuth` / `withActor` | Token, CSRF, rate limit, security headers, then a **database-resolved** actor — never JWT claims |
| Authorization | `lib/server/brandAccess.ts` | Brand scope **and** owner scope, applied independently |
| Service | `lib/server/*`, `lib/db/*` | Transactions, conditional updates, revalidation inside writes |
| Model | Prisma + composite keys | Cross-brand and cross-workspace references rejected by the database |

**Authentication coverage: 73 of 84 routes.** The 11 without an auth wrapper are
all legitimately public and were each checked:

| Route | Why public |
| --- | --- |
| `/auth/{login,register,logout,refresh,forgot-password,reset-password,verify-email}` | Authentication endpoints |
| `/health` | Liveness probe, no data |
| `/unsubscribe` | Token-authenticated one-click compliance link |
| `/webhooks/email`, `/webhooks/inbound` | Provider callbacks, signature-verified |

**Brand scope: 72 of 73 authenticated routes.** The 12 without it are
workspace-level or operational by design:

- `/workspace`, `/workspace/members`, `/workspace/plan`, `/admin/security`,
  `/auth/me` — workspace or self scope, no brand dimension.
- `/leads/import` — retired, returns 410.
- `/leads/import/confirm` — brand comes from the **stored preview**, never the
  request, so a confirmation cannot redirect an import.
- `/jobs/run`, `/jobs/status`, `/retries/run`, `/followups/dispatch`,
  `/sender-accounts/reset-daily` — operational triggers.

All five operational triggers were individually confirmed to be gated by
**both** `isBackgroundJobsEnabled()` (fail-closed) **and** an `ADMIN` role check.

### A false signal worth recording

The matrix showed detail routes such as `/batches/[id]/approve` with brand scope
but *no* owner scope. That was an artefact of the scan looking for the literal
token `ownerId`. Those routes call `requireBrandRecordAccess`, which delegates
to `canAccessBrandRecord` — and that applies **both** checks, returning `404`
when either fails. Verified by reading the handlers. No defect.

---

## 4. Dead-code register

| Item | Classification | Evidence | Action | Verification |
| --- | --- | --- | --- | --- |
| `lib/api/index.ts` | 5 — duplicate re-export surface | 0 importers; every consumer imports `./response` / `./validation` directly. Control: `lib/db/index.ts` has 35 importers | Removed | typecheck, lint, 257 tests, build |
| `lib/auth/index.ts` | 5 | 0 importers | Removed | as above |
| `lib/client/index.ts` | 5 | 0 importers; also re-exported only 8 of 14 client modules, so it was incomplete as well as unused | Removed | as above |
| `lib/context/index.ts` | 5 | 0 importers | Removed | as above |
| `lib/db/webhook-logs.ts` | 5 — superseded implementation | All 6 exports unreferenced. `app/api/webhooks/inbound/route.ts` uses `prisma.webhookLog` directly at 3 call sites | Removed, and its re-export dropped from `lib/db/index.ts` | as above |
| `SUPPORTED_WEBHOOK_PROVIDERS`, `SupportedProvider` | 6 — obsolete | 0 consumers. Listed `sendgrid`, `mailgun`, `postmark`, `smtp`, `generic` — providers never integrated. The webhook route handles `resend` and `brevo` only | Removed | as above |
| `RETRYABLE_STATUSES`, `RetryableStatus` | 7 — unreachable | 0 consumers. Control: `MAX_RETRY_ATTEMPTS` has 5, `RETRY_BACKOFF_MINUTES` has 3 | Removed | as above |
| `p-limit` | 7 — dependency | 0 imports. Superseded by `SendWorkItem`; Phase 5 recorded it as unused and deferred removal | Uninstalled | build + full suite |
| `cookie`, `@types/cookie` | 7 — dependency | 0 imports. Phase 4D flagged them and deferred removal | Uninstalled | build + full suite |

Lockfile impact: **23 lines**, only the named packages. `p-limit` remains as a
transitive dependency of another package, which is correct — it is no longer a
*direct* dependency.

---

## 5. Preserved despite appearing unused

Every one of these was flagged by a mechanical pass and kept after review. This
is the part of the audit that matters most: the cost of a wrong deletion here is
far higher than the benefit of a smaller repository.

| Item | Why it stays |
| --- | --- |
| **`lib/mock/production.ts`** | Nothing imports it — but `next.config.js` swaps it in by **string match** via `NormalModuleReplacementPlugin`, replacing `@/lib/mock/fetch` and `@/lib/mock/store` in production builds. **This is a production safety control.** Deleting it would silently ship the development mock into production. |
| `lib/security/encryption.ts` | Category 9 — uncertain. A correct AES-256-GCM implementation with no current caller. Encrypting stored sender credentials is a plausible near-term need, and deleting a working security primitive to save 40 lines is the wrong trade. Its *validation* defect was fixed instead (§6). |
| `prisma/seed.ts` | Never executed, but it is the intentional development seed and a Phase 8B input. |
| `docs/archive/phase7-sql/*.sql` | Operator scripts invoked by path, not imported. |
| `scripts/manual/email-diagnostic.ts`, `scripts/manual/test-send.ts` | Operator CLIs behind capability guards. |
| `tests/browser/*.spec.ts` | Playwright specs for the manual Phase 8C checklist. |
| `lib/jobs/*` | Never started, but the real background entry points. |
| ~180 exported types across 70 files | Mostly interfaces used as signature types within their own module. Removing them would be churn with real risk and no benefit. Reported, not touched. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Initially appeared unreferenced — they are read through `requireSecret('JWT_ACCESS_SECRET')`, a **string-based** lookup. Actively used. |
| `autoprefixer`, `postcss` | No source import; loaded **by name** from `postcss.config.js`. |
| `dotenv` | Imported as the subpath side-effect `'dotenv/config'` by two scripts. |
| `prisma`, `typescript` | Invoked by npm scripts, not imported. |

---

## 6. Defect found and fixed

**`ENCRYPTION_KEY` was a required production variable for a capability nothing
uses.** `validateEnv` listed it in `required`, citing
`lib/security/encryption.ts` — but no code path calls `encrypt`, `decrypt` or
`isEncrypted`. A production deployment would have been blocked, with a fatal
error, for a missing key that nothing would have read.

Fixed by removing it from `required` and validating its *shape* when present, so
a malformed key is still caught. The comment records that it becomes a hard
requirement the moment anything imports the module.

---

## 7. Frontend findings

Checked for the failure modes that survive a theme conversion or a refactor.

| Check | Result |
| --- | --- |
| Residual `dark:` classes after the light-theme conversion | **0** across all `.tsx`, `.ts` and `.css` |
| Internal `href` targets with no matching page | **0** |
| Modules nothing imports | 0, after the four barrels were removed |
| Duplicate API wrappers | None — one `lib/client/*` module per domain |
| Brand cache scoping | `brandScopedPath` centralises it; the SWR cache is keyed by selected brand, so switching refetches rather than showing another brand's rows |
| Mock vs real permissiveness | Mock handlers apply the same brand, owner and 404-vs-403 rules |

No frontend code changes were needed. **No visual claim is made** — nothing was
rendered in a browser. Phase 8C remains manual.

---

## 8. Backend findings

Audited against the failure modes in the brief: missing authentication,
workspace-only filtering where brand and owner are required, list routes scoped
while detail routes are not, trusting client-supplied identity, authorization
checked outside the transaction that writes.

**No defect found.** Specifically confirmed:

- Every client-supplied `brandId` passes through `requireBrandAccess` before use;
  brand is otherwise derived from a parent record (lead, batch, preview, email
  log).
- `resolveActor` re-reads role and workspace from the database on every request;
  the JWT's `workspaceId` is a convenience claim and never authority.
- Detail and write routes use `requireBrandRecordAccess`, which applies brand
  **and** owner checks and answers `404` for either failure.
- Suppression lookups filter on workspace and address only — `sourceBrandId`
  never narrows enforcement.
- Reply attribution resolves through the exact `EmailLog` via provider
  identifiers, never by recipient address.
- Operational trigger routes are gated by a fail-closed flag **and** `ADMIN`.

---

## 9. Database and schema findings

**No schema change was made, and none is proposed.** The two applied migrations
are byte-identical to the starting commit.

Read-only verification against `pshgednlxgrrsbyqvagl`:

| Check | Expected | Actual |
| --- | --- | --- |
| Application tables | 31 | **31** |
| Enum types | 15 | **15** |
| Migration ledger rows | 2 | **2** |
| Failed / rolled-back migrations | 0 | **0** |
| Baseline checksum | `4d7468fe…` | matches committed file |
| Index migration checksum | `28184b74…` | matches committed file |
| Browser-role table grants | 0 | **0** |
| `outreach_app` / `outreach_worker` with LOGIN | 0 | **0** — still NOLOGIN |
| RLS policies | 60 | **60** |
| Auth users | 1 | **1** |
| Storage objects | 0 | **0** |
| Extensions / event triggers | 5 / 7 | **5 / 7** |
| Application rows | 0 | **0** |

**No drift between repository and database.** No row contents were selected; only
counts and catalog metadata.

The seed still matches the schema and is unexecuted, as intended.

---

## 10. Documentation reconciliation

This was the largest real problem the audit found. The code was current; the
documentation was not.

| Document | Finding | Action |
| --- | --- | --- |
| `README.md` | **No mention of Brand anywhere** — the largest architectural feature was absent. Claimed admins have *"cross-workspace user and email visibility"*, which is **false and security-relevant**: admins are workspace-scoped. Told users to `cp .env .env.local`, copying the real secrets file. Documented `npm run db:migrate` (`migrate dev`) and `db:push` for setup, both of which would damage the established migration history. No mock-mode start, no status, no doc links. | Rewritten |
| `docs/OUTREACH_WORKFLOW.md` | 579 lines, **0 brand mentions**. Stated lead uniqueness as `workspaceId + ownerId + normalizedEmail` — stale since Phase 6B. §8 visibility table had no brand dimension. | Status banner added; §2 and §8 corrected in place. Mechanics preserved. |
| `docs/archive/PHASE_5_BACKEND.md` | Accurate for its time, but pre-Brand and read as current. | Labelled historical with a pointer to the current architecture |
| `docs/archive/PHASE_4D_CLEANUP.md` | Same | Labelled historical |
| `docs/EMAIL_DELIVERABILITY.md` | Reads as operational status; nothing in it has been exercised | Labelled as reference, not status |
| `docs/TESTING.md` | Did not exist | **Created** — what each layer proves and does not |

The five-tier hierarchy is now: `README.md` → architecture
(`PHASE_6B_BRAND_ARCHITECTURE.md`) → database operations (`PHASE_6`, `PHASE_7`)
→ history (`PHASE_4D`, `PHASE_5`, labelled) → testing (`TESTING.md`).

No historical document was deleted.

---

## 11. Repository structure

**No files were moved.** The layout is coherent, Next.js routing constrains the
`app/` tree, and broad moves would create noisy history for no functional gain.

Hygiene was already clean: no untracked non-ignored files, no tracked build
artifacts, logs, dumps or screenshots. `.next/` and `.test-build/` exist on disk
and are correctly gitignored.

---

## 12. Verification

```
npm run typecheck   → 0 errors
npm run lint        → 0 warnings, 0 errors
npm run test:unit   → 257 tests, 257 pass, 0 fail
git diff --check    → clean
prisma validate     → valid (offline, fabricated URL)
npm run build       → exit 0, 71 static pages, compiled with warnings
```

The build was run with all five capability flags explicitly `false`. It made
**no database connection, no provider call and no external diagnostic request**.
The only warning is a Sentry advisory that no `global-error.js` exists — an
observation, not a defect, and adding one would be a feature rather than cleanup.

### A verification mistake worth recording

Partway through, a chained shell command short-circuited on a `grep -c` that
returned exit 1, so the unit suite never re-ran and a **stale result file** from
the previous session was read instead — reporting 248 tests when the current
figure is 257. Caught by noticing an identical `duration_ms`. The commands were
re-run separately. Every figure above comes from a clean run.

---

## 13. Remaining gates

Unchanged by this audit. Nothing here has been done.

| Gate | State |
| --- | --- |
| **8A** — runtime role LOGIN, app off the schema owner | Blocked on credentials |
| **8B** — seed, integration, real concurrency | Not started |
| **8C** — manual browser checklist | Not started |
| Provider / email | Never contacted |
| Deployment | Never performed |

### Known limitations of a static audit

- Unused *exported types* were reported, not removed. A stricter tool could
  narrow that list; guessing would not.
- Dead code reachable only through runtime string construction cannot be proven
  dead statically. Nothing of that shape was found, but the method has that
  limit.
- Visual, accessibility and responsive correctness cannot be assessed from
  source.
- The unit suite runs against in-memory fakes with inline transactions, so it
  proves logic shape and not real database behaviour under concurrency.

---

## 14. Safety confirmation

- No email sent; no provider contacted.
- No worker, cron, retry or dispatch started.
- No seed executed.
- No deployment; no push.
- No Supabase Auth user, Storage object, Vault entry, extension, trigger, role,
  grant, policy, table, row or migration modified.
- No migration applied, resolved, reset, squashed or rewritten. Both applied
  migration files are byte-identical to `7d7b894`.
- No environment value read, printed, copied or committed — only variable names.
- Database access was read-only: catalog metadata and row **counts** only.
