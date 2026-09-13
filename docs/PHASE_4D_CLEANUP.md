# Phase 4D — dead-code cleanup and backend gap record

> **Historical record.** Completed at commit `b29cae9`, before the Brand layer,
> the database baseline and the Phase 8 audit existed. Kept as the record of
> what was found and removed at that time. It is **not** current guidance —
> several gaps listed here were closed in Phase 5 and later.
>
> Current status: [PHASE_8_RUNTIME_AND_INTEGRATION.md](PHASE_8_RUNTIME_AND_INTEGRATION.md).
> Current architecture: [PHASE_6B_BRAND_ARCHITECTURE.md](PHASE_6B_BRAND_ARCHITECTURE.md).

A cleanup pass before Phase 5. Scope was deliberately narrow: remove only code
proven unreachable, and record everything that is merely *waiting* for the real
backend rather than deleting it.

## Scope inspected

All 268 tracked files, by directory:

| Area | Inspected |
| --- | --- |
| `app/` | 29 pages/layouts, 55 API route handlers |
| `components/` | 39 components across ui, layout, leads, batches, followups, notifications, settings, dev |
| `lib/` | api, auth, client, config, context, db, email, jobs, mock, retry, safety, security, utils, webhooks, workflow, xlsx |
| Root/config | `middleware.ts`, `instrumentation.ts`, `next.config.js`, `tsconfig*.json`, `.eslintrc.json`, `playwright.config.ts`, `tailwind/postcss`, `sentry.*.config.ts` |
| Other | `prisma/`, `scripts/`, `tests/`, `docs/`, `.github/workflows/`, `package.json` + lockfile |

Not treated as authored source: `node_modules/`, `.next/`, `.git/`, caches,
generated Prisma client. No environment file, credential or secret was read.

Method: an import/reference sweep over every tracked source file (static and
dynamic imports, barrel specifiers, string endpoint literals, config paths),
then per-candidate manual confirmation. "No import found" was treated as a lead,
never as proof.

## Deleted

| Item | Classification | Evidence |
| --- | --- | --- |
| `components/layout/index.ts` | CONFIRMED UNUSED | Pure re-export barrel. Every consumer imports the concrete file (`@/components/layout/DashboardLayout` etc.). No importer of `@/components/layout`. |
| `components/ui/index.ts` | CONFIRMED UNUSED | Same, and stale: it omitted half the components (Skeleton, EmptyState, ConfirmDialog, Pagination, ActionMenu, BackLink). |
| `lib/email/index.ts`, `lib/jobs/index.ts`, `lib/retry/index.ts`, `lib/security/index.ts` | CONFIRMED UNUSED | Pure re-export barrels with zero importers of the bare directory specifier. **The modules they re-exported are untouched.** |
| `lib/client/leads.ts` → `sendLeadEmail()` | SUPERSEDED | Replaced by `sendOneOffEmail()`, which posts to the same `/api/leads/:id/send` and adds the sequence-pause confirmation. Zero callers. Its types (`SendLeadEmailData`/`Result`) are retained — still used by the replacement. |
| `lib/client/batches.ts` → `listBatchSteps()`, `addBatchStep()`, `removeBatchStep()` | SUPERSEDED | The review wizard does whole-sequence replace via `saveBatchSteps()` (PUT), which covers add, remove and reorder. Zero callers. |
| Mock routes `POST /api/batches/:id/steps` and `DELETE /api/batches/:id/steps/:stepId` | SUPERSEDED | Only reachable through the three wrappers above. No UI or test used them; unit tests exercise `GET` and `PUT` only. Mock-only routes — not a public API surface. |
| `lib/mock/store.ts` → `subscribeToSession()` + `sessionListeners` + `notifySession()` | CONFIRMED UNUSED | Nothing ever subscribed, so `notifySession()` iterated a permanently empty set on every sign-in/out. The auth context re-reads via `getMe()` instead. |
| `lib/mock/handlers/shared.ts` → `requireAdmin()` | CONFIRMED UNUSED | Handlers call `isAdmin()` / `forbidden()` directly. Zero callers. |
| `lib/xlsx/normalize.ts` → `normalizeEmail()` | CONFIRMED UNUSED | `validateEmailCell()` lowercases inline. Zero callers. |
| `tests/verify-open-tracking.ts` | OBSOLETE | Its own header states it "does not verify open tracking end-to-end" and is a placeholder. It points at `lib/webhooks/processor.ts`, which no longer exists. It is not collected by `test:unit` (`tests/unit/*.test.js`) or Playwright (`tests/browser`), and needs a live database. Its documented gap is preserved below. |

All deletions are tracked files, recoverable via `git revert` / `git show`.

## Consolidated / modified

- `components/leads/import/UploadStep.tsx` — `XLSX_MIME` was declared and never
  used. Rather than deleting a correct constant, it is now part of the file
  input's `accept`, so the OS picker filters properly.
- `lib/client/batches.ts` — dropped the now-unused `BatchStep` type import.
- `README.md` — the structure tree omitted `lib/{api,mock,safety,workflow,xlsx}`
  and the `batches`, `notifications`, `replies`, `team-performance` routes, and
  the feature list still implied generic "import". Corrected to describe XLSX
  import and the approval-based workflow.

No helper was merged with a similarly named one; nothing that enforces different
ownership or validation rules was combined.

## Deliberately preserved

Unreferenced, but **not** dead — each is infrastructure awaiting the real
backend, or a guard that must not be relaxed:

| Kept | Why |
| --- | --- |
| `lib/mock/production.ts` | Referenced by **string path** in `next.config.js` (`NormalModuleReplacementPlugin`). It is the production mock exclusion. An import sweep alone would wrongly flag it. |
| `lib/security/encryption.ts` (`encrypt`/`decrypt`/`isEncrypted`) | No caller yet, but `ENCRYPTION_KEY` is a required env var and sender credentials will need it. Phase 5. |
| `lib/db/*` (~40 unreferenced query helpers) | The database layer awaiting Phase 5 wiring. Absence of imports reflects the missing database, not dead code. |
| `lib/jobs/*`, `lib/retry/*`, `lib/email/*` internals | Disabled by fail-closed flags, not unused. |
| `lib/safety/controls.ts` (incl. `assertBackgroundJobsEnabled`, `isDatabaseOperationsEnabled`) | Phase 0 boundary guards. Deliberately repeated; never removed for being currently unreached. |
| `lib/client/{emails,templates,senderAccounts}.ts` → `getEmail`, `getTemplate`, `getSenderAccount` | Unreferenced, but each has a **real** implemented handler (`/api/emails/[id]` etc.). They are the client half of a working contract. UNCERTAIN → preserved. |
| `lib/client/leads.ts` → `reassignLead` | No UI yet, but `PATCH /api/leads/[id]` is real and admin reassignment is a stated requirement. UNCERTAIN → preserved. |
| All API routes and webhooks under `app/api/` | Not removed for lack of a frontend caller. `webhooks/email`, `webhooks/inbound`, `jobs/*`, `retries/*`, `sequences/*` and `unsubscribe` have external or provider callers that cannot be excluded. |
| CSV rejection strings and tests | Required coverage proving CSV is unsupported. No CSV parser remains. |
| One-off send, lead editing, external-reply recording, tasks, deletion | Intentional optional product features. |

## Dependencies

Every direct dependency resolved to at least one real import, script or config
reference, with one candidate:

- **`cookie` (+ `@types/cookie`) — unused candidate, NOT removed.** No
  `import`/`require` of the package exists anywhere; the app uses Next's own
  cookie APIs. It was left in place because removing it requires an `npm`
  operation that rewrites the lockfile, and `AGENTS.md` §3 requires explicit
  authorization for package removal. Recommend removing it in Phase 5 with
  `npm uninstall cookie @types/cookie --ignore-scripts --offline`.

`dotenv` initially looked unreferenced but is used as a side-effect import
(`import 'dotenv/config'`) in `scripts/` — kept.

No package was installed, removed, upgraded or audited in this pass.

## Client / mock / real API contract

| Area | Client caller | Mock | Real endpoint | Gap |
| --- | --- | --- | --- | --- |
| Leads CRUD, replies queue, mark replied/handled | `lib/client/leads.ts` | yes | **yes** (`/api/leads*`) | Mock adds per-user duplicate rules the real route does not enforce. |
| XLSX import | `XlsxImportModal` → `importLeads` | yes | **yes** (`/api/leads/import`) | Parsing is client-side. Real route has no per-user duplicate check, no `targetUserId`, and no `/api/leads/import/context`. |
| Batches, approval, sequence steps | `lib/client/batches.ts` | yes | **none** | Entire `/api/batches*` surface is mock-only: list, detail, steps (GET/PUT), approve, pause, resume, cancel, sender, recipients, leads, simulate-send. |
| Sender assignment | `listMemberSenders`, `MemberSenderSelect` | yes | **partial** | `/api/workspace/members` exists; `…/members/:id/senders` and `…/:id/sender` are mock-only. |
| One-off sending | `sendOneOffEmail` | yes | **yes** (`/api/leads/[id]/send`) | Real route does not enforce owner-scoped sender eligibility, the shared daily threshold, or sequence-overlap refusal. All mock-side today. |
| Qualification / reopen | `setQualification`, `reopenReply` | yes | **none** | `/api/leads/:id/qualification` and `/reopen` are mock-only; no `qualification` column exists in `schema.prisma`. |
| External reply | `recordExternalReply` | yes | **none** | `/api/leads/:id/external-reply` mock-only. No `source` / `recordedByUserId` columns. |
| Automated follow-ups | `listAutomatedSteps` | yes | **none** | `/api/followups/automated` mock-only. Real `/api/followups*` serves manual tasks only. |
| Manual tasks | `getFollowUps` etc. | yes | **yes** | Aligned. |
| Notifications | `lib/client/notifications.ts` | yes | **none** | All `/api/notifications*` mock-only. No notification table. |
| Team performance | `lib/client/performance.ts` | yes | **none** | `/api/performance` mock-only. |
| Dev clock | mock banner | yes | **none, by design** | `/api/dev/clock*` refuses unless mock mode is active. Must never gain a real handler. |

## Phase 5 follow-up

1. Build the real `/api/batches*` surface plus schema for batches, sequence
   steps, per-recipient step state and the approved-sequence snapshot.
2. Add `qualification`, reply `source` and `recordedByUserId` to the schema, and
   the matching endpoints.
3. Add notifications and team-performance tables and endpoints.
4. Enforce server-side, not just in the mock: owner-scoped sender eligibility,
   the shared daily threshold (workspace + user + sender + workspace day), and
   refusal to overlap a one-off send with a live sequence.
5. Enforce per-user duplicate detection (`workspaceId + ownerId + normalizedEmail`)
   on the real import route, and add `targetUserId` + import context.
6. **Open tracking** (carried over from the deleted placeholder test):
   `EmailLog` has no `providerMessageId` column, so provider IDs are not
   persisted and opens cannot be resolved back to the originating email. Add the
   column, persist it in `lib/email/sender.ts`, and align the webhook payload
   shape (`data.email_id` vs a top-level `emailId`) before relying on hosted
   open tracking.
7. Remove the `cookie` / `@types/cookie` dependency candidate.
8. Wire `lib/security/encryption.ts` into sender-credential storage.
9. Build admin lead-reassignment UI on the existing `reassignLead` client and
   `PATCH /api/leads/[id]` route.

## Limits of this cleanup

This pass removed only code proven unreachable by import, route, config, test
and string-literal analysis. It does **not** claim the project is free of dead
code or bugs: dynamic access patterns, provider-driven webhooks and
database-layer helpers cannot be fully proven unused while the backend is
disabled, so anything uncertain was kept. No behaviour was changed beyond the
`accept` filter noted above.
