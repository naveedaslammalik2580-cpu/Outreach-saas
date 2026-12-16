# Phase 6 — reconciled database baseline

> **Updated by Phase 6B.** The baseline described here now also carries the
> brand architecture. Brand-specific rules — the access model, what is scoped to
> a brand and what deliberately is not, and the suppression decision — live in
> [PHASE_6B_BRAND_ARCHITECTURE.md](PHASE_6B_BRAND_ARCHITECTURE.md). The counts,
> the model list and the lead rule below are current as of 6B; anything that
> reads as workspace-only should be read as workspace **and** brand.

Prepared and statically reviewed. **Nothing in this phase touched a database.**
No migration was applied, no DDL or DML was executed against Supabase, no seed
was run, no provider was contacted and no email was sent. All five Phase 0
controls stayed disabled throughout.

Everything below is a *plan and a set of files*, ready for controlled
application in Phase 7. Where this document says a constraint "prevents"
something, it means the constraint is written and reviewed — not that it has
been observed doing so on a real database.

---

## 1. What this phase was reconciling

The recovered Supabase project (`outreach saas`, `pshgednlxgrrsbyqvagl`) was
found in an unusual state:

| Fact | Consequence |
| --- | --- |
| Application data deleted by hand | No backfill is required, and no row needs preserving. |
| The obsolete pre-Phase-5 schema is still present (21 models) | It does not match the code and must be replaced, not amended. |
| `supabase_migrations.schema_migrations` empty | Supabase never recorded how that schema came to exist. |
| `_prisma_migrations` empty or absent | Prisma never recorded it either. |
| `prisma/migrations/` did not exist in the repository | Phases 1–5 changed `schema.prisma` and deliberately created no SQL. |

Read-only inspection through the Supabase MCP connector was attempted and
refused with a permissions error, so the table list above is taken from the
repository's own git history rather than from the live project. That is why
`docs/archive/phase7-sql/00_inventory.sql` exists and why Phase 7 begins by running
it: the reset must be justified by what the database actually contains, not by
what this document assumes it contains.

---

## 2. Migration authority

**Prisma remains the authoritative application migration system.** Supabase's
own migration ledger is not used for application tables and is never written to
by anything in this repository.

The old schema is **not** treated as already migrated. Nothing recorded it, and
its shape does not match the current models — baselining against it would mean
writing an upgrade migration by hand for a starting state no ledger describes,
and then asserting it was correct. Instead the obsolete objects are removed and
one baseline is applied to an empty application schema.

Four artefacts, deliberately separate:

| # | File | Kind | Applied by |
| --- | --- | --- | --- |
| 1 | `prisma/migrations/20260909120000_baseline_empty_application_schema/migration.sql` | Portable schema + CHECK constraints | `prisma migrate deploy` |
| 2 | `docs/archive/phase7-sql/02_supabase_security.sql` | Roles, grants, RLS — Supabase-specific | `psql`, by hand |
| 3 | `docs/archive/phase7-sql/03_verify.sql` | Read-only verification | `psql`, by hand |
| 4 | `docs/archive/phase7-sql/01_reset_application_objects.sql` | Destructive reset | `psql`, by hand, **once** |

Plus `docs/archive/phase7-sql/00_inventory.sql`, read-only, run first.

Why the split: roles and grants are properties of one deployment, not of the
application schema. A developer's local Postgres has no `anon` or
`authenticated` role at all, and a second environment may use different role
names. Keeping them out of the migration also keeps the migration reproducible
from `prisma/schema.prisma` alone.

The reset is not part of the migration for a blunter reason: a migration that
drops tables will eventually be run somewhere it should not have been.

---

## 3. Final schema

**31 models, 15 enums.**

<details>
<summary>Models</summary>

`ActivityLog`, `BatchApproval`, `BatchRecipient`, `BatchRecipientStep`,
`BatchStep`, **`Brand`**, **`BrandMembership`**, `Campaign`, `CampaignLead`,
`EmailDeadLetter`, `EmailLog`, `EmailRetry`, `EmailSuppression`,
`EmailTemplate`, `EmailUsage`, `FollowUp`, `FollowUpSequence`, `JobLock`,
`Lead`, `LeadImportPreview`, `LeadReply`, `Notification`, `OutreachBatch`,
`RateLimit`, `RefreshToken`, `SendWorkItem`, `SenderAccount`, `SenderDayUsage`,
`User`, `WebhookLog`, `Workspace`
</details>

<details>
<summary>Enums</summary>

`BatchState`, **`BrandStatus`**, `CampaignLeadStatus`, `CampaignStatus`,
`EmailSource`, `EmailStatus`, `LeadQualification`, `Plan`,
`RecipientStepState`, `ReplySource`, `Role`, `SendOutcome`, `Stage`,
`WarmupStatus`, `WorkItemState`
</details>

The generated baseline contains **31 tables, 15 enum types, 174 indexes**
(141 non-unique plus 33 unique), **85 foreign keys** and **45 CHECK
constraints**.

Everything above the `Part 2` banner in `migration.sql` is reproducible: it is
byte-identical to

```
prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script
```

run offline against a fabricated datasource URL. That equality was re-checked
after every schema change in Phase 6B, and it is the check to repeat before
Phase 7 applies anything.

### Relationship summary

```
Workspace ─┬─ User ─┬─ RefreshToken
           │        └─ (default sender → SenderAccount, SetNull)
           │
           ├─ Brand ─┬─ BrandMembership ── (→ User, composite on workspace)
           │         │
           │         ├─ SenderAccount ── SenderDayUsage
           │         ├─ EmailTemplate
           │         │
           │         ├─ Lead ─┬─ EmailLog ─┬─ EmailRetry
           │         │        │            ├─ EmailDeadLetter
           │         │        │            └─ (self: inReplyTo, SetNull)
           │         │        ├─ LeadReply ── (→ EmailLog, SetNull)
           │         │        ├─ FollowUp ── (→ FollowUpSequence, SetNull)
           │         │        ├─ CampaignLead
           │         │        ├─ BatchRecipient ── BatchRecipientStep
           │         │        └─ SendWorkItem
           │         │
           │         ├─ Campaign ─┬─ FollowUpSequence
           │         │            └─ (→ SenderAccount / EmailTemplate,
           │         │                 SetNull, brand-carrying)
           │         ├─ OutreachBatch ─┬─ BatchStep
           │         │                 ├─ BatchApproval
           │         │                 ├─ BatchRecipient
           │         │                 └─ SendWorkItem
           │         └─ LeadImportPreview
           │
           ├─ Notification        (brandId nullable — some notices are
           ├─ ActivityLog          workspace-level and belong to no brand)
           └─ EmailSuppression    (workspace-wide by design; sourceBrandId
                                   records origin and never narrows it)

Tenant-independent: EmailUsage, JobLock, RateLimit, WebhookLog
```

### What changed in this phase

| Change | Why |
| --- | --- |
| **Removed `WebhookEvent`** | Zero references anywhere in `app/`, `lib/`, `tests/`, `prisma/`. It duplicated `WebhookLog`, which the inbound webhook actually writes. Recoverable from git at `05816bf:prisma/schema.prisma`. |
| **14 composite foreign keys** | See §5. |
| **`@@unique([id, workspaceId])` on `User`, `Lead`, `SenderAccount`** | Composite-FK targets. Not a behavioural constraint — `id` is already unique. |
| **`EmailLog.workspace`** was a bare column | Now a real FK (Cascade). A workspace id that named nothing was possible. |
| **`EmailLog.inReplyTo`** was a bare column | Now a self-referencing FK (SetNull) with an index. It is written by `dispatchOutreach` and could previously point at a deleted message. |
| **`LeadReply.emailLog`** was a bare column | Now a real FK (SetNull). This pointer is how a reply is attributed to the exact message it answers; it must not be able to dangle. |
| **`SendWorkItem.emailLog`, `BatchRecipientStep.emailLog`** were bare columns | Now real FKs (SetNull). |
| **`ActivityLog.lead`** was a bare column | Now a real FK, **SetNull** — deleting a lead must not erase the audit trail of what was done to it. |
| **`WebhookLog` unique `(provider, eventType, emailId)`** | Webhook dedup was a read-then-write race. See §6. |
| **13 new indexes** | See §7. |
| **40 CHECK constraints** | See §6. |

### Code corrections made alongside

Four, each a confirmed mismatch between what the code assumed and what the
database guaranteed. No unrelated refactoring.

1. **`lib/server/dispatch.ts` — `EmailLog.from` was never written.**
   `senderAccountId` is SetNull on sender deletion, so a log whose sender
   account had been removed no longer recorded who sent it. The from-header is
   now stored on every log row, including the failed and uncertain ones.

2. **`lib/server/leadImport.ts` — confirmation was not atomic.**
   It read `preview.confirmedAt`, imported, then wrote `confirmedAt`. Two
   concurrent confirmations both passed the read. The write is now
   `updateMany({ where: { id, confirmedAt: null } })`, so the claim is the
   filter rather than the earlier read.

3. **`lib/db/users.ts` — `deleteUser` destroyed history silently.**
   Every relation on `User` cascades. It now counts email logs, leads, batches,
   activity logs and work items first and throws `UserHasHistoryError` with
   those counts if any is non-zero. No route calls `deleteUser`; this closes
   the hole before one does. Covered by `tests/unit/retention.test.ts`.

4. **`app/api/webhooks/inbound/route.ts` — dedup was a racy read.**
   It checked for an existing processed row, then created one, and treated a
   failed create as non-fatal. Two simultaneous redeliveries both passed. The
   new unique index makes the second `create` fail with `P2002`, which is now
   recognised and answered as a duplicate. The read is kept as a fast path.

Also: `prisma/seed.ts` was removed from the `tsconfig.json` exclude list, so the
seed is now type-checked against the generated client. It is the file most
likely to drift from the schema, and it was the only one not being checked.

---

## 4. Old-schema replacement strategy

```
00_inventory.sql   read-only    → confirm what exists and that it is empty
01_reset…sql       destructive  → drop the named application objects, once
migrate deploy     creates      → the baseline, against an empty schema
02_supabase…sql    grants       → roles, revokes, RLS, policies
03_verify.sql      read-only    → confirm the result
```

The reset **names every object it drops**. There is no `DROP SCHEMA public
CASCADE` and no loop over `pg_tables` — a loop would remove whatever else
happens to be in `public`, including something Supabase or an extension put
there. It cannot delete an object the author did not list.

It opens with a guard that counts rows in all 30 named tables and raises,
inside the transaction, if any is non-empty. The data was removed by hand
before this phase; the guard proves that is still true at the moment of the
drop rather than trusting a memory of it.

It does not name, and therefore cannot reach: `auth`, `storage`, `realtime`,
`vault`, `graphql`, `extensions`, `supabase_migrations`, `_realtime`, any
extension, any platform function, or the `public` schema itself.

---

## 5. Tenant integrity

### The lead rule

```
@@unique([workspaceId, brandId, ownerId, normalizedEmail])
```

> Phase 6B added `brandId` to this key. The two clauses below still hold; the
> brand adds a third, orthogonal axis.

Two members of one workspace **may** each own the same address — they are
separate relationships with separate conversations, and replies are resolved
through `EmailLog`, not by matching the recipient address. One member **may
not** own it twice **in the same brand**.

The same address **may** also exist under two different brands, whether owned
by the same person or not: approaching a company on behalf of Tetragenuis and
on behalf of TETRCPA are genuinely different relationships, with different
senders, different history and different replies. Collapsing them would make
one brand's outreach invisible to the other.

The three axes, stated once:

| Same address, different… | Allowed? | Why |
| --- | --- | --- |
| workspace | yes | different tenants entirely |
| brand | yes | different business identity, different relationship |
| owner (same brand) | yes | two members each working their own relationship |
| nothing (same brand, same owner) | **no** | that is a duplicate record |

`normalizedEmail` is `NOT NULL` with **no default**. An empty-string default
would collide across rows under that index, which is why the column is required
and every write path supplies it:

| Path | Where |
| --- | --- |
| `createLead` / `updateLead` | `lib/db/leads.ts` — normalizes centrally |
| Server-validated import | `lib/server/leadImport.ts` |
| Reassignment | `lib/server/leadEmail.ts` — checks the destination owner first |
| Seed | `prisma/seed.ts` |
| Legacy JSON import | Retired (410) |

A CHECK constraint adds `length > 0` and `= btrim(...)`.

**Lower-casing is deliberately not asserted in SQL.** `normalizeLeadEmail`
lowercases in JavaScript, and JS `toLowerCase` and Postgres `lower()` can
disagree on some non-ASCII characters. A CHECK that rejected a legitimate
address would be worse than the invariant is worth, so lower-casing stays
application-enforced.

### Composite foreign keys

Fourteen relationships now carry `workspaceId` in the key itself, referencing
`User(id, workspaceId)`, `Lead(id, workspaceId)` or
`SenderAccount(id, workspaceId)`:

| Child | Key | Delete |
| --- | --- | --- |
| `SenderAccount.owner` | `(ownerId, workspaceId)` | Cascade |
| `EmailTemplate.owner` | `(ownerId, workspaceId)` | Cascade |
| `Lead.owner` | `(ownerId, workspaceId)` | Cascade |
| `Campaign.owner` | `(ownerId, workspaceId)` | Cascade |
| `ActivityLog.user` | `(userId, workspaceId)` | Cascade |
| `LeadReply.lead` | `(leadId, workspaceId)` | Cascade |
| `OutreachBatch.owner` | `(ownerId, workspaceId)` | Cascade |
| `OutreachBatch.createdBy` | `(createdById, workspaceId)` | Cascade |
| `SendWorkItem.owner` | `(ownerId, workspaceId)` | Cascade |
| `SendWorkItem.lead` | `(leadId, workspaceId)` | Cascade |
| `SenderDayUsage.user` | `(userId, workspaceId)` | Cascade |
| `SenderDayUsage.senderAccount` | `(senderAccountId, workspaceId)` | Cascade |
| `Notification.user` | `(userId, workspaceId)` | Cascade |
| `LeadImportPreview.createdBy` | `(createdById, workspaceId)` | Cascade |

A bug that assembled a work item from one tenant's lead and another tenant's
owner is now rejected by the database rather than only by `assertSameWorkspace`.

### Invariants that remain application-enforced

These could not be stated in SQL without either a nullable column the code does
not expect or a constraint that risks a false rejection. Each is listed so it is
a known gap rather than an assumed guarantee.

| Invariant | Enforced by | Why not in SQL |
| --- | --- | --- |
| `Campaign.senderAccountId` / `templateId` belong to the campaign's workspace | `assertSameWorkspace` | Both are nullable with SetNull; a composite FK with a NOT NULL `workspaceId` is unenforced under MATCH SIMPLE the moment the other column is null, so it would read as protection without being it. |
| `EmailLog.senderAccountId` / `campaignId` / `batchId` belong to `workspaceId` | `dispatchOutreach` writes them together | `workspaceId` is nullable on `EmailLog`; same MATCH SIMPLE problem. |
| `BatchRecipient.leadId` belongs to the batch's workspace | `lib/server/batches.ts` | `BatchRecipient` has no `workspaceId` column; adding one to carry a constraint would denormalise the model for its own sake. |
| `normalizedEmail` is lower-cased | `normalizeLeadEmail` | Locale divergence, above. |
| `LeadImportPreview.targetOwnerId` is a member of the workspace | `resolveTargetOwner` | Would need a second composite FK on a column that is only ever equal to `createdById` for members. |
| A member may only send through a sender assigned to them | `checkSenderEligibility` | Ownership is a row-level fact; a constraint cannot see the acting user. |
| Reply attribution uses `emailLogId`, never the address | `lib/server/replies.ts` and the inbound webhook | A rule about which query is written, not about which rows may exist. |
| `LeadReply.providerMessageId` uniqueness assumes **one** inbound provider | Deployment configuration | The column has no `provider` companion. Adding a second inbound provider requires making this `(provider, providerMessageId)` first. |

### Historical attribution when ownership changes

`reassignLeadOwner` changes `Lead.ownerId` and **nothing else**. `EmailLog` rows
keep their own `sentById`, `ownerId` (the lead owner *at send time*),
`actingUserId` and, now, `from`. A reassignment is therefore visible as a
divergence between the lead's current owner and the historical one, rather than
being silently rewritten.

---

## 6. Constraints

40 CHECK constraints, in part 2 of the baseline migration. Prisma does not model
CHECK constraints, so `prisma migrate dev` neither creates nor drops them and
they survive later migrations untouched.

| Group | Constraints | What it prevents |
| --- | --- | --- |
| Non-negative counters | `SenderAccount`, `Campaign`, `SenderDayUsage`, `EmailUsage`, `RateLimit`, `EmailDeadLetter`, `LeadImportPreview`, `User.sessionVersion`, `Lead.score` (0–100) | A decrement without its increment silently corrupts a quota or a metric instead of failing. `SenderDayUsage.reserved` is the important one: a spurious release hands out capacity nobody took. |
| Retry and attempt numbers | `SendWorkItem.attempts ≥ 0`, `maxAttempts ≥ 1`, `attempts ≤ maxAttempts`; `EmailRetry.attemptNumber ≥ 1` | The retry decision compares the two; if `attempts` could exceed `maxAttempts` the comparison means nothing. |
| Step numbering | `BatchStep`, `FollowUpSequence`, `BatchRecipientStep`, `BatchApproval.version`, `SendWorkItem.batchStepNumber`, `EmailLog.batchStepNumber` | Step 1 is the initial message everywhere; a step 0 sorts ahead of it and dispatches first. |
| Lease consistency | `SendWorkItem`: `state = 'CLAIMED'` ⟺ `claimedBy` and `leaseExpiresAt` both set | A half-written claim. `claimedAt` is excluded — it is not cleared on release, so it is evidence, not state. |
| Outcome consistency | `EmailLog`: `outcome = 'UNCERTAIN'` ⟺ `uncertainAt` set. `BatchRecipientStep`: `SENT` ⇒ `sentAt` set | The reconciliation queue finds uncertain sends by `uncertainAt`; a step's accepted-at time is what the next step's due date is computed from. |
| Approval version | `OutreachBatch`: `approvedAt` ⟺ `approvedById`; `approvalVersion > 0` ⇒ approval and snapshot present. Same pairing on `Campaign` | A worker refuses to send when its `approvalVersion` differs from the batch's. That comparison is only meaningful if an approved batch really carries the record of what was approved. |
| Import idempotency | `LeadImportPreview`: `importedCount = 0` unless `confirmedAt` is set | Rows reported as imported by a confirmation that never happened. |
| Notification dedup | `read` ⟺ `readAt` | An unread notice with a read timestamp. |
| Tenant keys | `Lead.normalizedEmail` non-empty and trimmed; `SenderDayUsage.day` matches `YYYY-MM-DD`; `Workspace.timezone` and `slug` non-empty | A malformed day key silently creates a second quota bucket for the same day and doubles the allowance. |

### Unique constraints

| Constraint | Purpose |
| --- | --- |
| `Lead (workspaceId, ownerId, normalizedEmail)` | The tenant rule. |
| `EmailLog.idempotencyKey`, `SendWorkItem.idempotencyKey` | One logical send cannot produce two messages. |
| `SenderDayUsage (workspaceId, userId, senderAccountId, day)` | One counter per sender per workspace-local day; concurrent reservations serialise on it. |
| `Notification (userId, dedupeKey)` | One notice per event per recipient. |
| `WebhookLog (provider, eventType, emailId)` | **New.** Webhook-event deduplication. `emailId` is nullable and Postgres permits many NULLs, so events carrying no id are unaffected. |
| `LeadReply.providerMessageId` | One reply per inbound message. Nullable, so manually recorded replies need none. |
| `EmailLog.unsubscribeToken` | One token, one message. |

**`EmailLog.providerMessageId` is indexed but deliberately NOT unique.** A
provider message id is unique within one provider at best; a unique index would
reject a legitimate send the moment two providers issued the same string.
Provider-scoped lookup is served by `(provider, providerMessageId)`.
`03_verify.sql` asserts the absence of a unique index here.

---

## 7. Indexes

101 in total. The additions in this phase, and the query each serves:

**The four previously unindexed foreign keys.** Without an index on the
referencing column, applying `SetNull` or `Cascade` on the parent scans the
whole child table.

| Index | Fixes |
| --- | --- |
| `Campaign(senderAccountId)` | Deleting a sender account scanned every campaign. |
| `Campaign(templateId)` | Deleting a template scanned every campaign. |
| `FollowUp(sequenceId)` | Deleting a sequence scanned every follow-up. |
| `LeadReply(leadId)` | The existing composite starts with `workspaceId`, so a lead-only lookup was not served by it. |

**From real query patterns:**

| Index | Query |
| --- | --- |
| `Lead(workspaceId, ownerId, createdAt)` | `getLeadsPage` / `getLeadsByOwner` — owner-scoped pagination ordered by `createdAt`. |
| `Lead(workspaceId, replyHandled, repliedAt)` | `getRepliesPage` — the replies queue. |
| `EmailLog(workspaceId, outcome, uncertainAt)` | `listUncertainSends` — the reconciliation queue. |
| `EmailLog(workspaceId, sentById, createdAt)` | `performanceForUser` — per-member metrics over a date range. |
| `EmailLog(provider, providerMessageId)` | Provider message lookup, scoped by provider. |
| `EmailLog(inReplyToEmailLogId)` | Threading, and the SetNull path on delete. |
| `FollowUp(userId, done, scheduledAt)` | A member's own pending follow-ups, in due order. |
| `Notification(userId, createdAt)` | `listNotifications` — one reader, newest first. |
| `ActivityLog(workspaceId, createdAt)` | The activity feed. |
| `SendWorkItem(ownerId, state)` | A member's queue and the sender-quota view. |
| `SendWorkItem(senderAccountId)`, `(emailLogId)` | Previously unindexed FKs on the hot table. |
| `SenderDayUsage(workspaceId, userId, day)`, `(senderAccountId, day)` | Sender quota lookup. |
| `EmailRetry(success, scheduledAt)` | The retry sweep. |
| `BatchRecipientStep(emailLogId)`, `BatchApproval(approvedById)` | Previously unindexed FKs. |

**Already present and retained**, because they serve the hot paths:
`SendWorkItem(state, runAfter)` — the worker's claim query;
`SendWorkItem(leaseExpiresAt)` — lease recovery;
`BatchRecipientStep(state, dueAt)` — pending work by due time;
`LeadImportPreview(expiresAt)` — the expiry sweep.

**No index was removed.** The database is empty, so `pg_stat_user_indexes` shows
zero usage for every index — which is a statement about the database having no
traffic, not about any index being unnecessary. Reviewing index usage is a
task for real volume, and is listed in §12.

`03_verify.sql` includes a query that lists any foreign key whose columns are
not the leading columns of some index, so the class of bug that produced the
four fixes above is checked rather than remembered.

---

## 8. Deletion and retention

Technical behaviour only. **No legal or regulatory retention period is claimed
or implied anywhere in this repository.**

### Deleting a lead — `DELETE /api/leads/[id]`

| Effect | Relation | Rule |
| --- | --- | --- |
| Pending work stops | `SendWorkItem`, `BatchRecipient` → `BatchRecipientStep` | Cascade |
| Campaign membership removed | `CampaignLead` | Cascade |
| Follow-ups removed | `FollowUp` | Cascade |
| Messages and replies removed | `EmailLog`, `LeadReply` | Cascade |
| **Audit trail kept** | `ActivityLog.leadId` | **SetNull** — changed in this phase |

"Deleting a lead must stop pending work" is satisfied by the database, not only
by the application: `SendWorkItem.lead` cascades.

The message history cascading is a **deliberate choice**, and it is the erasure
behaviour: deleting a lead is how a person's record is removed, and leaving
their address and message bodies behind in `EmailLog` and `LeadReply` would
defeat that. Aggregate campaign counters (`Campaign.sent/opened/replied/
bounced`) are denormalised and survive, so campaign-level reporting does not
collapse when a lead is removed. The `ActivityLog` description text also
survives as a readable record of what was done.

### Deleting a sender account — `DELETE /api/sender-accounts/[id]`

Historical delivery attribution is preserved. `EmailLog.senderAccountId`,
`Campaign.senderAccountId`, `OutreachBatch.senderAccountId`,
`SendWorkItem.senderAccountId` and `User.defaultSenderAccountId` are all
**SetNull**. `EmailLog.from` now records the literal from-header, so a log whose
sender account is gone still says who sent it. `SenderDayUsage` cascades — a
counter for a sender that no longer exists is not history, it is a stale bucket.

### Deleting a campaign — `DELETE /api/campaigns/[id]`

`EmailLog.campaignId` is **SetNull**: the messages remain, attributed to their
lead, sender and member. `FollowUpSequence` and `CampaignLead` cascade — both
are the campaign's own structure.

### Removing a user

Every relation on `User` cascades. That is silent destruction of the member's
entire outreach history, so **`deleteUser` refuses** when any email log, lead,
batch, activity log or work item exists, throwing `UserHasHistoryError` with the
counts. No API route calls it today; the guard closes the hole before one does.

Removing a member is therefore a deliberate sequence — reassign their leads,
retire their senders, then delete — and the send history itself is not
transferable, which is why the guard refuses rather than warns.

`EmailLog.ownerId` and `actingUserId` are SetNull, so a member removed after
that sequence does not take the *attribution columns* of other members' logs
with them.

### Deleting a workspace

**Full cascade of every workspace-scoped table**, including users, leads,
messages, replies, batches, notifications, imports and audit records. This is
tenant erasure and is intended to be total.

No route performs it and no application code calls it. It is reachable only by
direct SQL as the migration owner, which is the correct level of friction for
an irreversible operation of that size. Note that the guard on `deleteUser`
does **not** apply here: the cascade runs in the database.

### Retained by design

| Record | Survives |
| --- | --- |
| `EmailLog` | Campaign deletion, sender deletion, owner/acting-user removal |
| `LeadReply` | Deletion of the message it answers (`emailLogId` SetNull) |
| `ActivityLog` | Lead deletion (`leadId` SetNull) |
| `BatchApproval` | Superseded approvals — each version is an immutable row |
| `SendWorkItem` | Deletion of the message it produced (`emailLogId` SetNull) |
| `Campaign` counters | Lead deletion |

---

## 9. Supabase access design

### Roles

| Role | Purpose | Privileges |
| --- | --- | --- |
| Migration owner (`postgres`) | Runs `migrate deploy`, owns the tables | Unchanged |
| `outreach_app` | Application runtime | `SELECT, INSERT, UPDATE, DELETE` on the 29 application tables. No DDL. Not an owner. |
| `outreach_worker` | The sending worker | `SELECT, INSERT, UPDATE` on the dispatch tables; `SELECT` on what it must read; **no `DELETE` anywhere**; no access to `RefreshToken` or `LeadImportPreview`; column-limited `SELECT` on `User`. |

Both are created `NOLOGIN`. Granting a password is a separate, out-of-band step
run by a human from a secure session, and **that statement is never committed**.
Neither role has `BYPASSRLS`, `SUPERUSER`, `CREATEROLE` or `CREATEDB`, and this
is re-asserted with an explicit `ALTER ROLE` so a later change that adds `LOGIN`
cannot quietly carry one along.

The worker's `User` grant is by column: `id`, `email`, `name`, `role`,
`workspaceId`, `defaultSenderAccountId`, `emailVerified`, `createdAt`,
`updatedAt`. Not `passwordHash`, `resetToken`, `verifyToken` or
`sessionVersion`. A row policy cannot express that; a column grant can.

### Why no `auth.uid()` policies

The application authenticates with its own JWTs in Next.js and reads through
Prisma over a direct Postgres connection. It does not use Supabase Auth, so
`auth.uid()` is null in every session it opens and an ownership policy written
against it would deny everything. `03_verify.sql` asserts that no policy in
`public` mentions `auth.uid()`.

### Two layers

**Grants** decide what a role may attempt — this is where the worker is
limited. **RLS** decides which rows it sees once it has a grant. Every
application table has RLS enabled with a permissive `FOR ALL` policy naming only
`outreach_app` (and a narrower one for `outreach_worker`). `anon` and
`authenticated` match no policy and hold no grant, so the Data API returns
nothing for these tables.

`FORCE ROW LEVEL SECURITY` is **not** used. The runtime roles do not own the
tables, so they are subject to RLS regardless, and leaving FORCE off keeps a
hands-on repair by the owner possible.

### Closing the Data API

```sql
REVOKE ALL ON SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES/SEQUENCES/FUNCTIONS IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ... FROM anon, authenticated;
```

Revoking schema `USAGE` is the outer wall: a table grant restored by accident is
still unusable without it. The default-privileges revoke stops the *next* table
created in `public` from being granted automatically.

**`service_role` is deliberately not revoked.** It holds `BYPASSRLS` by
Supabase's design, so revoking its grants would read as protection without being
it. The real control is that its key is a server-side secret this application
never sends to a browser. That is a named, accepted exposure, not an oversight.

### `public.rls_auto_enable()`

An application-created helper — it appears in no Supabase-provisioned schema and
nothing in this repository calls it. A function in `public` inherits `EXECUTE`
for `PUBLIC`, which includes `anon`, unless that is revoked; a helper that
toggles row-level security is not something an unauthenticated caller should be
able to run.

> **Corrected in Phase 7.** This section originally said the function would be
> dropped. Phase 7 inventory of the live database found an event trigger,
> `ensure_rls` (`ddl_command_end`), that *calls* it — so dropping the function
> while leaving the trigger would break every subsequent `CREATE TABLE`,
> including the baseline itself. The plan below is what the committed scripts
> actually do.

**It is kept, and its browser-facing EXECUTE is revoked.**
`01_reset_application_objects.sql` deliberately leaves every function alone, and
`02_supabase_security.sql` carries a `REVOKE ALL … FROM PUBLIC, anon,
authenticated` block naming this one function and skipping anything an
extension owns. RLS is *additionally* enabled explicitly and reviewably in that
same file, so RLS coverage does not depend on the trigger firing.
`03_verify.sql` asserts that no function in `public` is executable by a
browser-facing role.

### Not touched

No object in `auth`, `storage`, `vault`, `realtime`, `graphql` or `extensions`
is created, altered or revoked. No extension is installed or dropped. No
password appears in any committed file.

---

## 10. Seed

`prisma/seed.ts`, rewritten for the final schema and now type-checked.

**Opt-in is unchanged and still doubled:** the script exits unless *both*
`ALLOW_DATABASE_SEED` and `DATABASE_OPERATIONS_ENABLED` are exactly `"true"`.
`npm run db:seed` adds the same two checks in front, through
`scripts/require-capability.cjs`. It was not run.

Fixture: 2 workspaces · 5 users (2 admins) · 4 sender accounts · 3 templates ·
7 leads · 1 suppression · 2 campaigns · 2 batches (5 steps, 2 approvals, 3
recipients, 8 recipient steps) · 6 email logs · 2 replies · 3 work items · 2
sender-day counters · 4 notifications · 1 follow-up · 1 import preview · 4
activity records.

What it demonstrates:

- **The tenant rule.** `dana.fields@contoso.example` is owned by Raf and by
  Mira in the same workspace, and by Sena in the other one. Raf's is stored as
  `Dana.Fields@Contoso.example`, so the normalized form differs from the stored
  address. The fourth case — one member owning it twice — is what the unique
  index forbids.
- **Assigned and default senders.** Mira has an assigned sender and no default,
  so the "choose a sender" path is reachable.
- **Approval states.** One campaign never reviewed; one approved then paused.
  One batch completed; one paused by its owner. Every approved row carries
  `approvedAt`, `approvedById` and a snapshot.
- **Frozen attribution.** One log has `actingUserId` set — an admin sending on a
  member's behalf, with `sentById` and `ownerId` still the member's.
- **An uncertain send**, with `uncertainAt` set and its reserved capacity still
  held in `SenderDayUsage` — not released, because the message may have gone out.
- **Both reply sources.** One provider-matched with a `providerMessageId`, one
  recorded by a person with none.

**Nothing in it is dispatchable.** Every `SendWorkItem` is `SUCCEEDED` or
`CANCELLED`, both batches are `COMPLETED` or `PAUSED_BY_USER`, neither campaign
is `ACTIVE`, the one pending recipient step is due in the future, and the one
follow-up is scheduled five days out. `03_verify.sql` has a query that fails if
any claimable work exists after seeding.

Every address uses `.example` or `.invalid`, reserved by RFC 2606 and RFC 6761
and permanently unregistrable, so a seeded database cannot reach a real person
even if delivery were switched on.

---

## 11. Phase 7 — commands and sequence

Nothing below has been run.

### Environment

Placeholder names only. Real values are supplied out of band and never
committed; `.env` was not read, copied or modified in this phase.

```
DATABASE_URL="postgresql://<runtime-role>:<password>@<host>:6543/postgres?pgbouncer=true"
DIRECT_URL="postgresql://<migration-owner>:<password>@<host>:5432/postgres"
```

`DIRECT_URL` must be the session-mode port (5432) and the migration owner:
`migrate deploy` takes advisory locks, which pgbouncer's transaction mode
cannot hold. `DATABASE_URL` becomes `outreach_app` once that role has a
password.

Safety controls during Phase 7:

```
DATABASE_OPERATIONS_ENABLED=true    # only while applying, then back to false
EMAIL_DELIVERY_ENABLED=false
BACKGROUND_JOBS_ENABLED=false
ALLOW_EXTERNAL_DIAGNOSTICS=false
ALLOW_DATABASE_SEED=false           # true only for the optional seed step
```

### Sequence

```bash
# 1 — read-only. Read the output before continuing.
psql "$DIRECT_URL" -f docs/archive/phase7-sql/00_inventory.sql

# 2 — DESTRUCTIVE, once. Refuses if any listed table holds rows.
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f docs/archive/phase7-sql/01_reset_application_objects.sql

# 3 — confirm the reset. Query 1 should list no application table.
psql "$DIRECT_URL" -f docs/archive/phase7-sql/00_inventory.sql

# 4 — the baseline.
npm run db:migrate:status     # before Phase 7: one migration found, not yet applied
npm run db:migrate:deploy

# 5 — roles, grants, RLS.
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f docs/archive/phase7-sql/02_supabase_security.sql

# 6 — passwords, by hand, from a secure session. Never committed.
#     ALTER ROLE outreach_app    WITH LOGIN PASSWORD '…';
#     ALTER ROLE outreach_worker WITH LOGIN PASSWORD '…';
#     Then point DATABASE_URL at outreach_app.

# 7 — read-only verification.
psql "$DIRECT_URL" -f docs/archive/phase7-sql/03_verify.sql

# 8 — optional, development only.
ALLOW_DATABASE_SEED=true npm run db:seed
psql "$DIRECT_URL" -f docs/archive/phase7-sql/03_verify.sql   # section 14
```

`prisma migrate deploy` is used, never `migrate dev`, `db push` or
`migrate reset`. `migrate dev` would try to reconcile drift by generating a new
migration; `db push` writes no ledger entry at all; `migrate reset` drops the
database.

### Read-only verification

`03_verify.sql` covers, in order: tables and columns · enum types · primary
keys · foreign keys with their delete rules, including the 14 composite ones ·
unique constraints and indexes, including a check for unindexed foreign keys and
an assertion that `EmailLog.providerMessageId` is *not* unique · CHECK
constraints · RLS state per table · policies, with assertions that none names a
browser role and none uses `auth.uid()` · grants, with assertions that `anon`
and `authenticated` hold none, that the worker has no `DELETE` and cannot reach
`RefreshToken` or `LeadImportPreview`, and that neither runtime role has
`BYPASSRLS` · function execution privileges · migration history · row counts,
zero before the seed and the fixture's counts after it.

### Rollback and recovery

| Failure | Recovery |
| --- | --- |
| Inventory shows unexpected tables or rows | Stop. The reset's guard will refuse anyway. Decide what the objects are first. |
| Reset fails partway | It runs in one transaction; nothing is dropped. Fix and re-run. |
| `migrate deploy` fails partway | **A Prisma migration is not transactional across statements.** A failed apply leaves a half-created schema and a `_prisma_migrations` row with `finished_at` null, which blocks every later deploy. Recovery on an empty database: re-run the reset (which drops `_prisma_migrations`), then deploy again. `03_verify.sql` §12 checks for exactly this row. |
| `02_supabase_security.sql` fails | It runs in one transaction. It raises by name if a table is missing, which means the baseline did not complete. |
| Application cannot connect as `outreach_app` | Most likely the password step or `DATABASE_URL`. Point `DATABASE_URL` back at the migration owner to confirm the schema is fine, then fix the role. |
| RLS locks the application out | The migration owner is unaffected (FORCE is not used). Inspect `pg_policies`; the likely cause is `DATABASE_URL` naming a role with no policy. |

There is no data to lose. That is what makes this the right moment to do it —
the same sequence against a populated database would need a backup and a
restore plan, and this document would not be sufficient.

---

## 12. What Phase 6 did not establish

Offline validation only. These were the gates as Phase 6 closed.

> **Phase 7 update.** Gates 1 and 5 have since been passed against the live
> project — the baseline was applied and the CHECK constraints were exercised by
> rollback-only transactional tests. See
> [PHASE_7_DATABASE_APPLICATION.md](PHASE_7_DATABASE_APPLICATION.md). Gates 2, 3
> and 4 remain open: they need real concurrency, which Phase 7 did not attempt.
> The list below is left as written, as the record of what Phase 6 itself
> established.

1. **Migration replay.** The baseline has never been applied. `migrate diff`
   generated it and it was reviewed statement by statement, but it has not been
   executed against any Postgres, and no shadow-database replay was run.
2. **Concurrent quota reservation.** That two workers cannot collectively
   exceed the sender-day threshold. The unit tests run transactions inline, so
   they cannot show this.
3. **Work-item claiming under contention.** That the conditional `UPDATE` really
   is the lock, and that an expired lease is recovered exactly once.
4. **Idempotency under a genuine retry**, rather than under an inline fake.
5. **CHECK constraints against real writes.** Each was reviewed against the code
   path that produces the rows, but a constraint that rejects a legitimate write
   only reveals itself when that write happens.
6. **That `outreach_app` can run every query the application makes.** Only
   proven by running the application as that role.
7. **Index behaviour under volume.** Every index here is justified by a query in
   the code, not by a plan from a database with data in it.
8. **Supabase inspection.** The MCP connector refused read-only access, so the
   live project's contents are asserted from git history and must be confirmed
   by `00_inventory.sql`.

Carried forward from Phase 5 and still open: automated reconciliation of
`SendOutcome.UNCERTAIN` does not exist and remains a manual operator action;
the worker has never been started; inbound routing that carries the original
`Message-ID` is not configured; distributed rate limiting at the edge is not in
place.
