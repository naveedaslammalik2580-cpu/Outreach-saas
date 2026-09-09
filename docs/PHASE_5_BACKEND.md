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
| `POST /api/leads/import` | JSON rows | **REPAIR** | Duplicates were workspace-wide; now per owner, with `targetUserId`. |
| Lead uniqueness | `@@unique([workspaceId, email])` | **REPLACE** | Now `@@unique([workspaceId, ownerId, normalizedEmail])`. |
| `lib/db/leads.ts` | create/update | **REPAIR** | Normalizes the address centrally and surfaces duplicates as `DuplicateLeadError` (409) instead of a generic 500. |
| Inbound reply matching | lead lookup by address | **REPAIR** | Resolved leads by recipient address, which mixes two members who own the same address. Now identifier-first via `In-Reply-To` → `EmailLog`. |
| `verifyResendWebhook` (Svix HMAC) | Resend | **KEEP** | Correct for Resend, which signs through Svix. |
| `verifyBrevoSignature` (shared secret) | Brevo | **KEEP** | Deliberately different — Brevo does not sign webhooks the way Resend does. The two are not interchangeable. |
| `lib/retry/*`, `lib/jobs/*` | retries, cron | **KEEP, superseded for outreach** | Still used by campaigns/retries. New outreach dispatch uses `SendWorkItem`, not `p-limit` or process memory. |
| `/simulate-send`, `/api/dev/clock*` | mock only | **NOT IMPLEMENTED** | Deliberately no production counterpart. |
| Batches, notifications, performance, qualification, external replies, automated follow-ups, member senders | mock only | **ADD** | See §3. |

Nothing was removed in this phase. Superseded logic (`lib/email/sender.ts`) is
still referenced by the campaign path and stays until that path is migrated —
removing it now would break campaigns without a replacement.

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

1. **Backfill `Lead.normalizedEmail`** (`lower(trim(email))`) **before** creating
   the new unique index — it defaults to `''` and would collide.
2. **Resolve pre-existing duplicates.** Dropping `(workspaceId, email)` for
   `(workspaceId, ownerId, normalizedEmail)` is *more* permissive across owners
   but stricter within one, so audit for a single owner holding one address
   twice with different casing.
3. Backfill `EmailLog.workspaceId` / `ownerId` from the lead, and `source`
   (`CAMPAIGN` where `campaignId` is set, else `MANUAL`).
4. `EmailLog.idempotencyKey` is unique and nullable — existing rows stay null.
5. Set `Workspace.timezone` per tenant; `UTC` is only a safe default.
6. Add the partial-unique consideration for `LeadReply.providerMessageId`: it is
   nullable now, and Postgres already permits multiple nulls under a unique
   index, which is what manual replies need.
7. Index review under real volume, especially `SendWorkItem(state, runAfter)`.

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
| import context / preview / confirm | `/api/leads/import/{context,preview,confirm}` | **Implemented** (`preview` takes `multipart/form-data`; the frontend still posts parsed JSON rows to `/api/leads/import`, which now enforces per-user duplicates) |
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

## 8. Verification

| Check | Result |
| --- | --- |
| `prisma validate` (offline, isolated, fabricated URLs) | **valid** |
| `prisma generate` (offline, isolated, no `.env`) | **succeeded** |
| `npm run typecheck` | **0 errors** |
| `npm run lint` | **0 warnings** |
| `npm run test:unit` | **189 passing, 0 failing** |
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

## 9. Deferred to Phase 6

1. Generate and apply the migration, with the backfills in §2.
2. Enforce `sessionsValidFrom` in the refresh handler.
3. Reconciliation job for `SendOutcome.UNCERTAIN` rows.
4. Start the worker (`runSendWorker`) under a platform-worker identity, distinct
   from workspace admin rights, once `BACKGROUND_JOBS_ENABLED` is true.
5. Migrate the campaign send path onto `dispatchOutreach`, then retire
   `lib/email/sender.ts`.
6. Configure inbound routing so replies carry the original `Message-ID`.
7. Distributed rate limiting at the edge.
8. Point the import wizard at `/api/leads/import/preview` + `/confirm` so the
   server-validated path is the one the UI uses.
9. Real-database concurrency and migration tests.
