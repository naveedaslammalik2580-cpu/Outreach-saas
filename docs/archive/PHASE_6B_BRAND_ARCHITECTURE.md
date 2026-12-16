# Phase 6B — brand-scoped workspace architecture

Adds a first-class **Brand** to the schema, the API and the UI, and threads it
through every operational record, before the Phase 6A baseline is applied.

Nothing in this phase ran against a database. No migration was applied, no seed
executed, no provider contacted, no worker or cron started. All five Phase 0
controls stayed `false` throughout.

---

## 1. Brand, campaign, batch — three different things

These get conflated, and conflating them is what produces outreach sent under
the wrong company name.

| | What it is | Lifetime |
| --- | --- | --- |
| **Brand** | A permanent business identity inside one workspace: Tetragenuis, Pentium Solution, TETRCPA. | Permanent. Archived, never casually deleted. |
| **Campaign** | One outreach initiative run *for* one brand — "Agency Partnership Outreach, September 2026". | Weeks or months. Many per brand. |
| **Batch** | One enrolment of specific recipients into a sequence, reviewed and approved as a unit. | Days. Many per campaign. |
| **Sequence** | The initial email plus its follow-up steps, inside a batch. | The batch's lifetime. |

A brand has many campaigns. A campaign belongs to exactly one brand and does
not move once it has operational history. Everything below a brand — leads,
senders, templates, campaigns, batches, message history, replies, follow-ups,
queued work — resolves to exactly one brand.

```
Workspace
└── Brand ── BrandMembership → User
    ├── Leads          ├── Campaigns ── CampaignLead
    ├── SenderAccounts ├── Batches ── BatchRecipient ── BatchRecipientStep
    ├── Templates      ├── EmailLog ── LeadReply
    ├── FollowUps      └── SendWorkItem
    └── LeadImportPreview
```

---

## 2. The access model

Roles are unchanged: `ADMIN` and `USER`. No brand-manager role was added.

### Two checks, never one

This is the single most important rule in the phase.

```
brand scope   →  WHICH brands        (role + BrandMembership)
owner scope   →  WHOSE records in them (unchanged from Phase 5)
```

They are **independent**. Being assigned to a brand grants the right to work
*in* it. It grants no right to read another member's leads, replies, campaigns
or sends inside it. Collapsing the two is what would turn "Raf can work on
Tetragenuis" into "Raf can read Mira's Tetragenuis pipeline", and every scoped
query therefore applies both.

### What each role sees

| | Brands | Records within them |
| --- | --- | --- |
| **ADMIN** | every brand in **their own** workspace | every record |
| **USER** | only brands with a `BrandMembership` row | only records they own |

Neither may ever reach another workspace.

**Admins deliberately hold no `BrandMembership` rows.** Their access follows
from the role, so an admin cannot be locked out of their own workspace by a
missing grant, and revoking a membership can never silently demote one.

### A member with no brands

`listAccessibleBrandIds` returns `[]`, which every scoped query applies as
`brandId: { in: [] }` — matching nothing. This is a real state, not an error: a
member created but not yet assigned sees a "no brand access assigned" screen and
no operational data at all. The empty array is passed explicitly rather than
defaulted, so a caller cannot forget it and fall through to an unscoped query.

### 404, not 403

A brand in another workspace, a brand the member is not assigned to, and a
brand id that was never issued all answer **404**. If they answered differently
the difference would enumerate the tenant. `403` stays reserved for operations
no member may perform under any circumstances — creating a brand, assigning a
member — where refusing reveals nothing about what exists.

### Nothing from the client is authorization

A brand id in a query string, a request body, a header, a cookie or the
browser's remembered selection is a **request**, never evidence. Every entry
point re-derives what is permitted from the database and intersects the request
with it. A requested brand outside the permitted set narrows the result to
nothing rather than silently widening to "everything you can see" — widening
would answer a different question than the one asked and hide the refusal.

---

## 3. Central authorization helpers

`lib/server/brandAccess.ts` is the only place these rules are stated.

| Helper | Purpose |
| --- | --- |
| `requireWorkspaceAdmin(actor)` | 403 guard for admin-only endpoints |
| `listAccessibleBrandIds(actor, opts)` | the permitted set, ids only |
| `listAccessibleBrands(actor, opts)` | the same, with name/slug/status for selectors |
| `requireBrandAccess(actor, id, opts)` | one named brand; `requireActive` for anything that *starts* work |
| `assertBrandAccessWithin(tx, …)` | the same check inside a caller's transaction |
| `principalBrandAccessWithin(tx, userId, …)` | the same for a *third party* — the owner an admin is acting for |
| `brandScope` / `brandOnlyScope` | a Prisma `where` fragment applying both narrowings |
| `canAccessBrandRecord(actor, ids, record)` | both checks against an already-loaded row |
| `requireBrandRecordAccess(actor, record, …)` | load-and-check in one step |
| `assertSameBrand(actor, brandId, refs)` | caller-supplied ids must belong to the named brand |
| `resolveBrandContext(actor, url)` / `scopedBrandIds(ctx)` | actor + permitted set + requested filter |
| `ownerFilter(actor)` | the owner half of the pair; `undefined` for an admin |
| `notificationScope(actor, url)` | notification reads: brand-scoped rows plus workspace-level ones |
| `readBrandParam(searchParams)` | reads `?brandId`; `all` and absent both mean "everything permitted" |

`requireActive` marks the boundary between reading and starting: an archived
brand's history stays fully readable, but it cannot begin a campaign, an import
or a send.

---

## 4. What carries a brand

**Required `brandId` (14 models).** `BrandMembership`, `SenderAccount`,
`EmailTemplate`, `Lead`, `Campaign`, `CampaignLead`, `EmailLog`, `LeadReply`,
`FollowUp`, `OutreachBatch`, `BatchRecipient`, `BatchRecipientStep`,
`SendWorkItem`, `LeadImportPreview`.

**Nullable `brandId` (2 models).** `Notification` and `ActivityLog` — some
notices and audit lines are workspace-level (a member joined, the plan changed)
and belong to no brand. `SetNull`, so the record outlives its brand.

**Provenance only.** `EmailSuppression.sourceBrandId` — see §8.

**Resolved through a parent, deliberately not duplicated.** `BatchStep`,
`BatchApproval`, `FollowUpSequence`, `EmailRetry`, `EmailDeadLetter`,
`SenderDayUsage`. Each cascades from a brand-scoped parent, so it has exactly
one brand without carrying a column that could drift out of step with it.

**Tenant-independent, correctly.** `EmailUsage`, `JobLock`, `RateLimit`,
`WebhookLog`, `RefreshToken`, `User`, `Workspace`.

### Composite keys that carry the brand

Cross-brand references are rejected by Postgres, not by a handler that could be
bypassed. Each child key includes `brandId` and points at a `(id, brandId)`
unique index on the parent:

| Prevented | Enforced by |
| --- | --- |
| A campaign enrolling another brand's lead | `CampaignLead → Campaign(id, brandId)` **and** `→ Lead(id, brandId)` |
| A batch enrolling another brand's lead | `BatchRecipient → OutreachBatch(id, brandId)` and `→ Lead(id, brandId)` |
| A step escaping its recipient's brand | `BatchRecipientStep → BatchRecipient(id, brandId)` |
| A message logged against another brand's lead | `EmailLog → Lead(id, brandId)` |
| A reply attached to another brand's lead | `LeadReply → Lead(id, brandId)` |
| A follow-up on another brand's lead | `FollowUp → Lead(id, brandId)` |
| Work queued for another brand's lead or batch | `SendWorkItem → Lead(id, brandId)`, `→ OutreachBatch(id, brandId)` |
| A membership crossing workspaces | `BrandMembership → Brand(id, workspaceId)` **and** `→ User(id, workspaceId)` |
| A brand escaping its workspace | every `(brandId, workspaceId) → Brand(id, workspaceId)` |

### The mirror-column pattern

`Campaign.senderAccountId`, `Campaign.templateId` and
`OutreachBatch.senderAccountId` are **optional** and must stay `SET NULL` — a
campaign has to survive its sender being deleted. But Postgres requires every
referencing column of a `SET NULL` key to be nullable, and `brandId` is not.

So each gains a nullable mirror — `senderBrandId`, `templateBrandId` — that
tracks `brandId` whenever the pointer is set, with a CHECK keeping them equal
and consistently null:

```sql
Campaign_sender_brand_consistent
Campaign_template_brand_consistent
OutreachBatch_sender_brand_consistent
```

The composite key then reads `(senderAccountId, senderBrandId) →
SenderAccount(id, brandId)`. "A campaign cannot use another brand's sender" is
a database rule, and deletion still nulls both columns together.

The mirrors are written in one place each (`lib/db/campaigns.ts`,
`lib/server/batches.ts`), which is what keeps them honest.

### Brand CHECK constraints

| Constraint | Rule |
| --- | --- |
| `Brand_name_trimmed_present` | name non-empty and trimmed |
| `Brand_slug_normalized` | slug matches `^[a-z0-9]+(-[a-z0-9]+)*$` |
| the three `*_brand_consistent` above | mirror equals `brandId`, or both null |

Plus `Brand_workspaceId_slug_key` (one slug per workspace) and
`BrandMembership_brandId_userId_key` (one grant per member per brand — a
repeated assignment is a no-op, not a second row).

### Invariants that stay application-enforced

Stated here because they could not be expressed safely in SQL:

- `Notification.brandId` / `ActivityLog.brandId` agreeing with `workspaceId` —
  a `SET NULL` key cannot include the non-nullable `workspaceId`.
- `EmailLog.campaignId` / `batchId` belonging to the log's brand — both are
  optional back-references without mirror columns.
- `LeadReply.emailLogId`, `BatchRecipientStep.emailLogId`,
  `SendWorkItem.emailLogId` pointing within the same brand.
- Lower-casing of `normalizedEmail` (see the 6A document for why).

---

## 5. Archival and deletion

**Archiving is the normal path and deletes nothing.** An `ARCHIVED` brand keeps
every lead, message, reply, report and audit line exactly where it was, still
rendering its brand name. What it withdraws is the right to *start* something:
`requireActive` refuses new campaigns, imports and sends.

**Hard deletion is refused whenever a brand holds anything.** Two layers:

1. `deleteBrand` counts thirteen relations first and throws
   `BrandHasRecordsError` with the counts, so an admin is told what they would
   have destroyed rather than shown a foreign-key error.
2. Every operational child holds `ON DELETE NO ACTION` against `Brand`. Even a
   direct `DELETE FROM "Brand"` fails.

`NO ACTION` rather than `RESTRICT` is deliberate. `RESTRICT` fires immediately
and would make *workspace* deletion impossible, because a workspace cascade
removes brands and their children in the same statement. `NO ACTION` is checked
at end of statement, so it blocks a bare brand delete while still permitting the
cascade that removes both together.

**Revoking a membership deletes nothing.** The member's leads, messages,
replies and history in that brand stay exactly as they were, still attributed to
them. They simply stop being able to reach them. That is the whole reason
membership and ownership are separate concepts.

---

## 6. Leads and imports

The unique key is `(workspaceId, brandId, ownerId, normalizedEmail)`. The three
independent axes are tabulated in
[PHASE_6_DATABASE_BASELINE.md §5](PHASE_6_DATABASE_BASELINE.md).

Brand is **required** on create, edit and import. There is no default: guessing
one would file a prospect under the wrong business identity.

Duplicate detection is scoped to the brand as well as the owner
(`ownerEmailSet`, `otherOwnersEmailSet` in `lib/server/leadEmail.ts`), matching
the index exactly — reporting a cross-brand address as a duplicate would block a
legitimate import.

### Brand reassignment

Permitted **only** while the lead has no campaign, batch, email, reply,
follow-up or work-item history. Otherwise it is refused with an explanation.
Historical records are never rewritten to simulate a transfer: the past happened
under the identity that was used at the time.

Reassigning an *owner* additionally requires the new owner to have access to the
lead's brand, or the reassignment would hand them a record they cannot see.

### Imports

The brand is chosen at upload and stored on `LeadImportPreview`. Confirmation
reads it **from the stored preview, never from the request**, so a confirmation
cannot redirect an import into a different brand.

`confirmPreview` runs in one transaction that: re-validates brand access for
both the uploader and the target owner (so revocation and archiving apply to old
previews), claims the preview with a conditional `updateMany … WHERE confirmedAt
IS NULL` **before** inserting, and rolls the claim and every inserted lead back
together on failure.

---

## 7. Senders, templates, campaigns and dispatch

A sender account and a template each belong to exactly one brand. **Brand is
never inferred from the email domain** — two brands may share a domain and one
brand may use several. The stored `brandId` is the authority.

A campaign may only use a sender and template from its own brand, and enrol
leads from its own brand. Enforced at three levels: `assertSameBrand` in the
handler for a readable 404, the composite keys for the guarantee, and
`checkSenderEligibility(… brandId)` at dispatch.

`resolveDefaultSender` will not carry a member's default sender across from
another brand — that would send this brand's outreach under another brand's
name.

### Approval

The approval fingerprint now binds the brand alongside the copy, the sender and
the schedule (`sequenceSnapshot` in `lib/workflow/sequence.ts`). Moving a batch
to another brand invalidates its approval exactly as rewriting the copy does:
*"is this the right message?"* and *"is this the right company sending it?"* are
the same review question.

There is still exactly **one** approval system. Approval remains separate from
activation and from sending.

### Dispatch

`dispatchOutreach` takes `brandId` and re-validates it rather than trusting the
caller — a work item may have been queued before a brand-affecting edit. Both
the lead lookup and the sender check are brand-filtered, and a mismatch returns
`LEAD_WRONG_BRAND` before any capacity is reserved or any provider is called.

The worker re-checks `batch.brandId === item.brandId` before dispatching, on top
of the existing approval-version check, so a stale queued row cannot go out under
an identity nobody approved.

Quotas, suppression, owner-assigned sender rules and the uncertain-send handling
are unchanged.

---

## 8. Suppression stays workspace-wide

**Decision: a suppressed address is blocked across every brand in the
workspace.** The unique key stays `(workspaceId, email)`.

A complaint, a hard bounce or an unsubscribe is a statement by a person about
being contacted by *this business* — not about one of its brands. If suppression
only stopped the brand it arose in, the same workspace could keep mailing the
same person under a second brand, which is precisely what anti-spam law and
every major provider treat as evasion.

`sourceBrandId` is nullable and records **where a suppression came from**, for
support and reporting. It must never appear in a suppression lookup;
`checkLeadSendable` filters on workspace and address only.

"Unsubscribe from this brand only" is **not** implemented, and is not a gap to
be filled casually: it needs per-brand consent records and a per-brand
unsubscribe surface, not a narrower `WHERE` clause.

---

## 9. Replies and notifications

A reply's brand and ownership come from **the exact `EmailLog` it answers**,
resolved through provider identifiers (`In-Reply-To` → `providerMessageId`).
Never from the recipient address, which two members — or two brands — may
legitimately share.

An unresolvable reply is still recorded as unmatched rather than guessed.

Manually recorded replies take their brand from the lead, and are stored with
`source = MANUAL` and the acting user, so they are never counted as
provider-confirmed.

Notification deep links carry no authority. `href` is a convenience; the handler
behind it performs its own brand and owner checks, so following a notification
can never widen access.

---

## 10. Member creation and brand assignment

The project has **no invitation-token flow** — an admin creates members directly
at `POST /api/workspace/members`. That architecture was preserved; no parallel
invitation system was invented.

`createMemberWithBrands` does all of this in **one transaction**:

1. re-verify the acting admin belongs to this workspace and is an `ADMIN`;
2. reject duplicate brand ids in the request;
3. require at least one brand for a `USER` (admins need none);
4. confirm every named brand is **active and in this workspace** — a
   cross-workspace or unknown id fails the whole call, because partial success
   would leave an admin believing they granted access they did not;
5. create the user;
6. create the memberships.

A failure at any step rolls back the member *and* the assignments together.

Later changes go through `POST`/`DELETE /api/brands/[id]/members`
(`addMemberBrand` is idempotent via `skipDuplicates`) or `setMemberBrands`,
which replaces a member's whole set atomically.

---

## 11. Frontend

| Piece | Where |
| --- | --- |
| Admin Brands page — list, create, edit, archive, restore, members | `app/brands/page.tsx` |
| Shared brand selector | `components/brands/BrandSelector.tsx`, mounted in `TopBar` |
| Brand state + remembered selection | `lib/context/brand-context.tsx`, mounted in `app/layout.tsx` |
| Brand-scoped request layer | `lib/client/brands.ts`, applied in `lib/client/api.ts` |

Filtering is applied **centrally**, not page by page: `brandScopedPath` appends
`brandId` to every scoped API path, and the SWR cache is keyed by the selected
brand so switching refetches rather than showing another brand's rows. That is
why individual pages need no per-page filter code and cannot forget one.

The remembered selection lives in `localStorage` and is **validated against the
server's answer on every load**; an invalid or revoked selection is cleared. It
is a convenience, never authorization — the server re-derives the permitted set
regardless.

`ADMIN` may choose *All Brands* or one brand. `USER` sees only assigned brands,
and a single-brand member defaults straight to it. Creating a campaign, a lead
or an import requires an active brand, and New Campaign filters the eligible
senders and templates to the chosen brand. Campaigns carry a Brand column.

The light theme, overlay behaviour, accessibility and the Phase 5 reply-access
corrections were preserved — verified by diff review, not by a browser run.

---

## 12. Mock mode

Fixtures: **Tetragenuis**, **Pentium Solution**, **TETRCPA** in the main
workspace plus a brand in a second workspace; an admin who sees all three, one
member assigned only to Tetragenuis, one assigned to Pentium Solution and
TETRCPA; brand-specific leads, senders, templates, campaigns, replies and
notifications, with owner-separated leads.

`lib/mock/brandScope.ts` mirrors the real rules — including that suppression is
workspace-wide and that owner privacy applies inside an assigned brand. **Mock
mode is never more permissive than the real API**, so it cannot be used to
exercise a bypass the server would refuse. The production mock-mode guard is
unchanged.

---

## 13. Manual browser checklist

Not executed in this phase. Every item needs a running app with a seeded
database, which Phase 7 gates.

1. Sign in as an admin: the selector offers *All Brands* + all three brands.
2. Switch brands: leads, campaigns, batches, replies and email history all
   change; nothing from another brand survives the switch.
3. Sign in as the Tetragenuis-only member: only Tetragenuis is offered, and
   another member's Tetragenuis leads are **not** visible.
4. Edit the URL to a brand id that member is not assigned to → 404, no data.
5. Sign in as a member with **no** assignments → "no brand access assigned",
   no operational data.
6. Create a brand, archive it, confirm history still renders and that New
   Campaign / New Lead / Import refuse it.
7. Assign and remove a member; confirm removal hides the brand but the member's
   records still exist for an admin.
8. Create a campaign: only same-brand senders, templates and leads are offered.
9. Approve a campaign, change its brand-affecting content, confirm approval is
   invalidated.
10. Confirm the Campaigns table shows the Brand column and that a remembered
    selection survives a reload but is cleared when access is revoked.

---

## 14. Remaining Phase 7 gates

Unchanged from Phase 6A, plus:

- Every constraint and index in this document exists only in
  `migration.sql`. **None has been applied.**
- The brand integrity queries in `docs/archive/phase7-sql/03_verify.sql` (§"Phase 6B
  Brand integrity") have never been run. Each must return zero rows.
- Real-database concurrency remains unproven. The unit fakes run transactions
  inline, so they do **not** demonstrate that the atomic member-plus-membership
  write, the import claim, or the composite keys behave correctly under genuine
  concurrent load.
- Migration replay against a real Postgres has not been performed.
