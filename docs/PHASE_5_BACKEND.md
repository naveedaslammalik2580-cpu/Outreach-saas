# Phase 5 — backend for the approved outreach workflow

Extends the existing Next.js + custom-JWT + Prisma backend so the production API
supports the workflow the frontend already implements. No parallel backend, no
replacement auth system, no SQL migration (Phase 6 owns that).

All five Phase 0 controls stayed disabled throughout. Nothing connected to a
database, provider or scheduler.

## 1. Review decisions

| Area | Source | Decision | Reason |
| --- | --- | --- | --- |
| `middleware/auth.ts` (`withAuth`) | token, CSRF, rate limit, headers | **KEEP** | Correct shape. Wrapped rather than replaced. |
| Role checks in routes | `getUserById` then compare | **KEEP + consolidate** | Already read from the DB, not the JWT. Now behind one helper. |
| `lib/api/response.ts` | envelope helpers | **KEEP** | The client already speaks this shape. |
| Actor resolution | scattered per route | **ADD** `lib/server/authz.ts` | One place resolves role *and* workspace from the user row; `workspaceId` in the token is a convenience claim, never authority. |
| `lib/email/sender.ts` | send + quota | **REPLACE** with `lib/server/dispatch.ts` | It called the provider *before* taking quota, so concurrent senders could both pass the check; and a timeout was logged as a clean failure. |
| `POST /api/leads/[id]/send` | one-off send | **REPAIR** | Accepted any workspace sender (an admin could send through an unrelated member's account), skipped the shared threshold, and could overlap a live sequence. |
| `POST /api/leads/import` | JSON rows | **RETIRED (410)** | Let the browser decide what was created. Replaced by server-validated `preview` + `confirm` — see §9.1. |
| Lead uniqueness | `@@unique([workspaceId, email])` | **REPLACE** | Now `@@unique([workspaceId, ownerId, normalizedEmail])`. |
| `lib/db/leads.ts` | create/update | **REPAIR** | Normalizes the address centrally and surfaces duplicates as `DuplicateLeadError` (409) instead of a generic 500. |
| Inbound reply matching | lead lookup by address | **REPAIR** | Resolved leads by recipient address, which mixes two members who own the same address. Now identifier-first via `In-Reply-To` → `EmailLog`. |
| `verifyResendWebhook` (Svix HMAC) | Resend | **KEEP** | Correct for Resend, which signs through Svix. |
| `verifyBrevoSignature` (shared secret) | Brevo | **KEEP** | Deliberately different — Brevo does not sign webhooks the way Resend does. The two are not interchangeable. |
| `lib/retry/*`, `lib/jobs/*` | retries, cron | **KEEP, migrated** | Now route through `dispatchOutreach` via the sender adapter. `SendWorkItem` replaces `p-limit` and process memory for the sequence path. |
| `/simulate-send`, `/api/dev/clock*` | mock only | **NOT IMPLEMENTED** | Deliberately no production counterpart. |
| Batches, notifications, performance, qualification, external replies, automated follow-ups, member senders | mock only | **ADD** | See §3. |

Nothing was deleted. `lib/email/sender.ts` is retained as a **thin adapter**
over `dispatchOutreach` with no delivery or quota logic of its own — see §9.2.
Three callers still use its signature, so it is a translation layer rather than
a second pipeline.

## 2. Schema changes

Validated offline (`prisma validate` → valid) and the client was generated from
an isolated copy with no `.env` present. **No migration was created or applied.**

**Modified**

| Model | Change |
| --- | --- |
| `Workspace` | `timezone` (default `UTC`) — the daily threshold resets at workspace-local midnight. |
| `User` | `defaultSenderAccountId`, `sessionsValidFrom` (invalidates refresh tokens issued before a password reset). |
| `Lead` | `normalizedEmail`, `qualification`; **unique changed** from `(workspaceId, email)` to `(workspaceId, ownerId, normalizedEmail)`. |
| `EmailLog` | `ownerId`, `actingUserId`, `workspaceId`, `source`, `batchId`, `batchStepNumber`, `inReplyToEmailLogId`, `provider`, `outcome`, `uncertainAt`, `idempotencyKey` (unique). |
| `LeadReply` | `emailLogId`, `source`, `recordedByUserId`, `handled`, `handledAt`; `providerMessageId` now nullable (manual records have none). |

**Added** — `OutreachBatch`, `BatchStep`, `BatchApproval`, `BatchRecipient`,
`BatchRecipientStep`, `SendWorkItem`, `SenderDayUsage`, `Notification`,
`LeadImportPreview`, plus enums `LeadQualification`, `ReplySource`,
`EmailSource`, `SendOutcome`, `BatchState`, `RecipientStepState`,
`WorkItemState`.

### Phase 6 migration requirements

The intended path is a **clean baseline against an empty database**. Everything
below is written for that case; the backfills are conditional and apply only if
old records are ever recovered or imported.

**Main path (new, empty database)**

1. Generate one baseline migration from the current schema and apply it. There
   is no existing data, so no backfill is required.
2. Set `Workspace.timezone` per tenant as workspaces are created; `UTC` is only
   a safe default.
3. Review indexes under real volume, especially `SendWorkItem(state, runAfter)`.

`Lead.normalizedEmail` has **no default**. An empty-string default would have
collided across rows under `@@unique([workspaceId, ownerId, normalizedEmail])`,
so the column is required and every write path supplies it: `createLead` and
`updateLead` normalize centrally (`lib/db/leads.ts`), the server import writes it
explicitly (`lib/server/leadImport.ts`), and the legacy JSON import route is
retired.

**Conditional backfills — only if legacy rows are restored**

- Populate `Lead.normalizedEmail` (`lower(trim(email))`) *before* creating the
  unique index, and resolve any single owner holding one address twice under
  different casing.
- Populate `EmailLog.workspaceId` / `ownerId` from the lead, and `source`
  (`CAMPAIGN` where `campaignId` is set, else `MANUAL`).
- Existing campaigns will have no approval and will report as review-required
  until somebody approves them. This is deliberate.

`LeadReply.providerMessageId` is nullable so manually recorded replies can exist
without one; Postgres permits multiple nulls under a unique index, which is what
that needs.

## 3. Client → real API coverage

| Client call | Real endpoint | Status |
| --- | --- | --- |
| `listBatches`, `getBatch`, `createBatch`, `updateBatch` | `GET/POST /api/batches`, `GET/PATCH /api/batches/[id]` | **Implemented** |
| `listBatchSteps`/`saveBatchSteps` | `GET/PUT /api/batches/[id]/steps` | **Implemented** |
| `approve`/`pause`/`resume`/`cancel`/`sender` | `POST /api/batches/[id]/{approve,pause,resume,cancel,sender}` | **Implemented** |
| `listBatchRecipients`, `addLeadsToBatch` | `GET /api/batches/[id]/recipients`, `POST …/leads` | **Implemented** |
| `listNotifications`, `unreadCount`, `markRead`, `markAllRead` | `/api/notifications*` | **Implemented** |
| `getPerformance` | `GET /api/performance` | **Implemented** |
| `setQualification`, `reopenReply`, `recordExternalReply` | `/api/leads/[id]/{qualification,reopen,external-reply}` | **Implemented** |
| `listAutomatedSteps` | `GET /api/followups/automated` | **Implemented** |
| `listMemberSenders`, `setMemberSender` | `GET /api/workspace/members/[id]/senders`, `PATCH …/sender` | **Implemented** |
| import context / preview / confirm | `/api/leads/import/{context,preview,confirm}` | **Implemented and wired.** The wizard uploads the workbook to `preview` and confirms by id. `POST /api/leads/import` is retired (410). |
| `simulateBatchSend`, dev clock | — | **Deliberately absent in production** |

## 4. Authorization

- Role **and** workspace come from the user row on every request. A token
  claiming another workspace is ignored.
- `resolveTargetOwner` is the only place a caller-supplied identity is accepted:
  a member naming anyone else gets 403; an admin naming a user outside their
  workspace gets 404 (so other tenants cannot be probed).
- A record that exists but belongs to another member reads as **404**, not 403.
  403 is reserved for operations no member may perform at all.
- `assertSameWorkspace` validates ids passed for connection (leads, senders,
  templates, campaigns) before they are used.

### Known authentication limits (not changed here)

- Rate limiting is backed by a `RateLimit` table but is **not** a distributed
  guarantee under multiple instances without a shared store; treat it as
  best-effort and put a real limiter at the edge.
- `sessionsValidFrom` is in the schema; the refresh handler must be updated in
  Phase 6 to reject tokens issued before it. Until then, a password reset does
  not invalidate live refresh sessions.
- Webhook verification falls back to accept-all when `NODE_ENV === 'development'`
  and no secret is set. It rejects in every other environment.

## 5. Dispatch, quotas and retries

Order in `dispatchOutreach`: eligibility → **reserve capacity** → provider call
(no transaction held) → commit or release.

- The threshold is `workspace + user + sender + workspace-local day`, shared by
  manual, sequence and retry sends.
- `accepted` is never decremented — a later bounce does not refund a send.
- A rejection releases the reservation; an **uncertain** outcome keeps it.
- `SendWorkItem` gives durable claiming: a conditional `updateMany` is the lock,
  `leaseExpiresAt` recovers a dead worker, and `idempotencyKey` is unique on both
  the work item and the email log.
- Retries are opt-in by classification. Anything unrecognised is treated as
  permanent so a new provider error cannot cause an unbounded loop.
- Senders are never rotated automatically; a threshold pause never overrides a
  pause the user chose.

### Ambiguous provider outcomes

A timeout after possible acceptance is stored as `SendOutcome.UNCERTAIN` with
`uncertainAt`, the reservation is kept, and the work item stops in
`WorkItemState.UNCERTAIN`. It is **not** retried and **not** failed over to the
other provider.

Resend (SDK v6) accepts an `idempotencyKey`, which is passed through, so a
reconciling resend is safe there. **Brevo's transactional API has no equivalent**
— an uncertain Brevo send must be reconciled by message lookup before any
resend. The two providers are not interchangeable in this respect.

We do not claim exactly-once delivery.

## 6. Webhooks and replies

- Resend: Svix HMAC. Brevo: shared secret. Verified per provider, not with one
  invented scheme.
- Inbound replies resolve **In-Reply-To → `EmailLog` → lead → owner → workspace**.
  Address matching alone is gone, because two members may own the same address
  and it would attribute a reply to the wrong conversation.
- **Limitation:** when `In-Reply-To` is absent or does not match a message we
  sent, the event is acknowledged and recorded as unmatched rather than guessed.
  Making this reliable needs inbound routing configured so replies carry the
  original `Message-ID`; that is a provider-configuration task for Phase 6.
- Inbound events deduplicate on the provider's `email_id`; `recordProviderReply`
  deduplicates again on `LeadReply.providerMessageId`.
- Manual external replies are `source = MANUAL` with the acting user, have no
  provider id, and are reported separately in metrics.

## 7. Metrics

Reply rate is **unique contacted leads that replied ÷ unique leads contacted**,
both sides from the same cohort. A lead that received four emails and replied
once is 1/1, not 1/4. Total reply *messages* is reported separately and is never
the numerator. `TRANSACTIONAL` mail is excluded from outreach metrics. A zero
denominator yields 0.

`delivered` currently mirrors `accepted`: neither provider gives a delivery
event we persist, so claiming a distinct delivered count would be inventing one.

## 7a. Correction to the earlier safety record

The first Phase 5 report stated both that the real `.env` was never read and
that the initial Prisma generation auto-loaded it. Those cannot both be true.

What actually happened: **the first `prisma generate` invocation was run from
the project directory, and the Prisma CLI auto-loaded `.env`** (it printed
"Environment variables loaded from .env"). Generation was then re-run from an
isolated copy containing no environment file, and that is the run the committed
client came from.

The isolated rerun does not undo the earlier access. No secret value was
printed, logged or committed, and `prisma generate` does not connect to a
database — but the environment file was read by that first command, contrary to
the instruction, and the earlier report should have said so plainly.

Subsequent Prisma invocations, including this pass, ran only from the isolated
copy with fabricated `DATABASE_URL` / `DIRECT_URL` and no `.env` present.

## 8. Verification

| Check | Result |
| --- | --- |
| `prisma validate` (offline, isolated, fabricated URLs) | **valid** |
| `prisma generate` (offline, isolated, no `.env`) | **succeeded** |
| `npm run typecheck` | **0 errors** |
| `npm run lint` | **0 warnings** |
| `npm run test:unit` | **215 passing, 0 failing** |
| `git diff --check` | **clean** |

New backend tests run the **real service modules** with Prisma and the email
provider replaced by in-memory fakes (`tests/unit/helpers/`), covering: quota
reserve/commit/release, the shared threshold and its key, timezone day
boundaries, sender eligibility and cross-workspace refusal, suppression
independent of duplicate ownership, uncertain outcomes, idempotent replay,
attribution, ownership tampering, per-user uniqueness, atomic reassignment,
retry classification, notification dedupe and per-user read state, qualification
vs stage, mark-handled inertness, reply dedupe, approval snapshots, sequence
timing, and import confirmation idempotency.

### What these tests do **not** prove

- **Real concurrency.** The fake runs transactions inline. Reserve-before-dispatch,
  lease-based claiming and conditional updates are *implemented*; they are not
  *verified* under genuine parallelism. That needs a real database with two
  workers and belongs to Phase 6.
- Real provider behaviour, webhook signatures against live payloads, actual
  delivery, and migration correctness are all unverified here.
- No route handler was executed end-to-end; routes are thin wrappers over the
  tested services.

## 9. Completion pass

Three implementation gaps from the first Phase 5 report are now closed.

### 9.1 XLSX import goes through server validation

**Before:** the wizard parsed the workbook in the browser and posted the rows it
had accepted to `POST /api/leads/import`. The browser decided what was created,
so a hand-built request could claim any rows at all — bypassing workbook
parsing, the 500-row cap, formula detection and the per-owner duplicate rule.

**Now:**

```
upload .xlsx (+ worksheet, mapping, target owner)
  -> POST /api/leads/import/preview     server parses the real bytes, classifies
                                        rows against the database, stores a
                                        preview scoped to uploader + workspace
                                        + target owner + worksheet, with expiry
  -> user reviews the server's rows and totals
  -> POST /api/leads/import/confirm     creates the leads, once
```

The browser still parses locally, but only to offer worksheet choice and instant
feedback. Confirmation sends **only the preview id**, so nothing the client
computed can widen what gets created. Changing the workbook, worksheet, mapping
or target owner produces a new preview and drops the old one.

`POST /api/leads/import` now answers **410 Gone** with a message pointing at the
two-step flow — an explicit refusal rather than a silent 404, so no caller keeps
using the bypass unnoticed. Single-lead creation via `POST /api/leads` is
unchanged. Mock mode implements the same two routes and parses workbooks with
the same bounded reader, so development mode is a compatible contract rather
than a shortcut, and the real frontend never falls back to mock results.

Transport fix: `apiRequest` no longer forces `Content-Type: application/json`
onto a `FormData` body — doing so stripped the multipart boundary and made the
upload unparseable.

### 9.2 Every outreach path shares one dispatch service

`lib/email/sender.ts` is now a **thin adapter with no delivery or quota logic of
its own**; it translates the old signature into `dispatchOutreach`. That single
change moved the campaign, follow-up and retry paths onto the shared rules.

| Entry point | Service path | Reaches provider via |
| --- | --- | --- |
| `POST /api/leads/[id]/send` (one-off) | `dispatchOutreach` | `sendEmail` (providers) |
| `POST /api/batches/[id]/approve` -> `SendWorkItem` -> `runSendWorker` | `dispatchOutreach` | `sendEmail` |
| Automatic follow-up steps (sequence) | same work-item queue | `sendEmail` |
| `POST /api/campaigns/[id]/send` -> `dispatchCampaign` | `sender.ts` adapter -> `dispatchOutreach` | `sendEmail` |
| Campaign job (`lib/jobs/send-campaigns`) | same as above | `sendEmail` |
| `POST /api/followups/dispatch` -> `dispatchDueFollowUps` | `sender.ts` adapter -> `dispatchOutreach` | `sendEmail` |
| Follow-up job (`lib/jobs/send-followups`) | same as above | `sendEmail` |
| `POST /api/retries/run` -> `executePendingRetries` | `sender.ts` adapter -> `dispatchOutreach` | `sendEmail` |
| Transactional account mail (`lib/email/transactional.ts`) | **separate on purpose** | Resend directly, behind the same delivery control |

There is no other route to a provider. Every path above therefore enforces
current ownership and workspace, owner-scoped sender eligibility, suppression
and unsubscribe, the shared ten-email counter, per-message idempotency, and
accepted/failed/uncertain outcome handling.

**Campaign approval.** Being `ACTIVE` was previously enough to send, which meant
nobody had to review the content. `Campaign` now carries `approvedAt`,
`approvedById` and `approvedSnapshot`, and `dispatchCampaign` returns a
`blockedReason` instead of sending when a campaign is unapproved or was edited
after approval. Legacy campaigns are **not** auto-approved — approval is an
explicit action at `POST /api/campaigns/[id]/approve`.

Also removed from the campaign path: the local `dailyLimit - dailySent` headroom
slice and the `p-limit` concurrency cap. Neither can coordinate across
processes; capacity is now reserved per message by the shared quota service.
(`p-limit` is consequently unused in application code and is a dependency-removal
candidate for a later pass.)

### 9.3 Password reset revokes sessions

**Before:** the reset read the user, then updated the password, then deleted
refresh tokens — three separate steps. Two concurrent submissions of the same
token could both succeed, a refresh running between the update and the delete
could mint a surviving session, `sessionsValidFrom` was never written, and an
access token already issued kept working for the rest of its 15 minutes.

**Now:**

- The token is consumed by a **conditional update** (`updateMany` matching
  `resetToken` and an unexpired `resetTokenExpiry`). The second submission of the
  same token matches nothing.
- Password hash, token clearing, `sessionsValidFrom` and deletion of every
  refresh token happen in **one transaction**.
- Refresh rotation is likewise conditional: `deleteMany` on the presented token
  must remove exactly one row, and `sessionsValidFrom` is re-read *inside* the
  transaction. A refresh that raced the reset finds its token already gone, or
  fails the freshness check, and mints nothing.
- `withAuth` — the chokepoint every authenticated route passes through —
  compares the access token's `iat` against `sessionsValidFrom` and refuses
  anything older, clearing the cookie. Legacy routes get this for free.
- `iat` is truncated to whole seconds by jsonwebtoken, so it is rounded up to
  the end of its second. A token minted in the same second as the reset stays
  valid (it is the new one); the previous second is rejected.

Ordinary refresh with an expired access token is unaffected, other users are
untouched, and signing in with the new password works normally. Errors stay
generic — an unknown, used or expired token all return the same message — and no
token or password is logged.

## 10. Deferred to Phase 6

1. Generate and apply the baseline migration (§2).
2. **Reconciliation of `SendOutcome.UNCERTAIN`.** There is no automated
   provider lookup today, and none was invented. Uncertain rows are persisted,
   excluded from retry and from worker claiming, and listed by
   `listUncertainSends(workspaceId)` so an authorised operator can see them.
   Resolving one currently requires a person to check the provider's own logs
   and then mark the row. Resend's `idempotencyKey` makes a reconciling resend
   safe there; **Brevo has no equivalent**, so a Brevo uncertainty must be
   resolved by message lookup before any resend.
3. Start the worker (`runSendWorker`) under a platform-worker identity, distinct
   from workspace admin rights, once `BACKGROUND_JOBS_ENABLED` is true. The
   existing `/api/jobs/*` and `/api/retries/*` routes remain workspace-admin
   actions and grant no platform-global authority.
4. Configure inbound routing so replies carry the original `Message-ID`;
   until then an unmatched reply is recorded as unresolved rather than guessed.
5. Distributed rate limiting at the edge.
6. Remove `p-limit`, now unused in application code.
7. Real-database concurrency and migration tests (§8).
