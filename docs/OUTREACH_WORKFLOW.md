# Outreach workflow

> **Status — updated 2026-09-10.** This document describes the import → review →
> approval → send mechanics, and those are still accurate. It was written before
> the Brand layer existed, so it describes scoping in terms of *workspace and
> owner* only.
>
> **Everything below is now additionally scoped by brand.** Wherever this
> document says a record is visible workspace-wide, read it as *within the
> brands the reader may access*. The authoritative access model is
> [PHASE_6B_BRAND_ARCHITECTURE.md](PHASE_6B_BRAND_ARCHITECTURE.md); the two
> places where the brand changes a rule outright are corrected inline below
> (§2 and §8).

How leads get from a spreadsheet into a reviewed, approved, scheduled batch —
and what stops sending along the way.

> **Mock-only for now.** Everything below is implemented in the frontend and the
> development mock API (`NEXT_PUBLIC_MOCK_MODE=true`). No database table, server
> route, background job or provider integration exists for it yet. The section
> [Deferred to the backend phases](#deferred-to-the-backend-phases) lists what
> still has to be built for real.

## 0. Automation first, manual actions optional

The product's main workflow is automated: import leads, review a batch, approve
it once, and let the sequence send. Manual actions still exist, but they are
deliberately secondary.

On the leads list and the lead detail page:

- **Add to batch** is the primary button for a lead not yet enrolled.
- **View batch** replaces it once the lead is in a running sequence.
- Everything else — send a one-off email, edit, record an external reply,
  delete — lives under **More actions**.

New recipients can only be added to a batch in `DRAFT` or `READY_FOR_REVIEW`.
An approved or running batch refuses them: its owner approved a specific list,
and quietly extending that list would send to people nobody signed off on. A
lead already in the batch, or already in another live sequence, is reported and
skipped rather than enrolled twice.

### One-off sending

**Send one-off email** opens a compose step and then a review step. Opening it
sends nothing; the message goes only when the reviewer presses **Send this
email**. That single confirmation is the approval for that one message — no
batch is created.

A one-off send is not a bypass. It runs the same checks as an automated step:

- the sender must be **assigned to the lead's owner** and active;
- the shared daily counter (workspace + user + sender + workspace day) applies,
  and a rejected attempt does not consume allowance;
- unsubscribed and suppressed leads are refused;
- if the lead has a live sequence, the send is refused until the sender
  explicitly confirms pausing it, so a lead never receives both.

When an admin sends for a member, the email is attributed to the **member**
(owner and sender), and the admin is recorded separately as the person who sent
it. Historical attribution is never rewritten afterwards.

## 0b. Replies: handling versus qualification

These are two different things and are stored separately.

| Action | Means | Never does |
| --- | --- | --- |
| **Mark handled** / **Reopen** | A person has reviewed this reply | Send anything, change qualification, delete history, restart a sequence |
| **Set qualification** | Whether the lead is a real opportunity: *Not assessed*, *Qualified*, *Not qualified* | Move the lead to MEETING or CLOSED |

Qualification is a field of its own precisely because the old "Qualify" button
moved the lead straight to `MEETING`, which conflated an assessment with a
booked meeting. Pipeline `stage` is still edited on the lead itself.

A **new** reply clears the handled flag, so the lead returns to the queue even
if an earlier reply was already dealt with.

**Record external reply** logs a reply that arrived out of band — a call, a
forward. It is stored with `source: MANUAL` and the name of whoever recorded it,
so it is never presented as provider-confirmed mail. Like a real reply, it stops
the lead's remaining cold-outreach steps.

Replies resolve through the exact original email log and provider message id,
never by matching an address, so two users owning the same address keep entirely
separate conversations.

## 0c. Automatic follow-ups versus manual tasks

The Follow-ups screen has two tabs, because these are different kinds of thing:

- **Automated emails** — steps an approved sequence sends by itself. Each row
  shows the lead, batch, step number, planned time and timezone, subject
  preview, assigned sender, and a plain-language status (waiting, scheduled,
  sent, stopped, paused, failed). There is deliberately **no "Mark done"**:
  nobody completes an email by hand. The controls are pause, resume, and view
  batch.
- **My tasks** — reminders a person completes: create, edit, due date, notes,
  mark done, reopen, delete with confirmation. Completing a task records that
  *you* did something. It never claims an email was sent.

## 0d. Follow-up sequences

A batch carries a sequence: step 1 is the initial email, plus up to
`MAX_SEQUENCE_STEPS` follow-ups. The review wizard edits each step's template,
subject and body, sets the delay after the previous step, previews
personalization for every step, and allows removing or reordering follow-ups
before approval. Step 1 always stays first.

Editing a step changes the batch only — the original template is untouched.

Approval happens once, in the final summary, and freezes an immutable snapshot
of the sequence, sender and start time. If any of those change afterwards, the
snapshot no longer matches and **unsent steps stop** until the batch is approved
again. Sent steps are unaffected.

### Scheduling rules (mock)

- A follow-up's clock starts at the **previous accepted send**, not at import.
- A later step never runs while an earlier one is unresolved.
- Repeated simulation calls cannot send a step twice — each step leaves
  `PENDING` exactly once.
- A reply, unsubscribe, complaint or bounce stops **all** the lead's remaining
  cold-outreach steps.
- Pauses, sender eligibility, the daily threshold and the schedule are all
  respected.
- A batch is `COMPLETED` only when every recipient's whole sequence is terminal
  — not when the initial emails have gone out.

Sending is only ever simulated, on an explicit request. There is no timer, cron
or provider call. Because a real follow-up waits days, mock mode offers a
clearly labelled development-only control in the mock banner to advance the
simulated clock to the next due step. Those routes (`/api/dev/clock*`) refuse
unless mock mode is active, so they cannot exist in a production build.

## 0e. Deletion and history

Deleting a lead asks for confirmation, cancels its pending steps, and removes
its tasks and campaign membership. It deliberately **keeps** email logs and
replies, so send history, attribution and reply counts stay truthful; historical
views tolerate a missing lead. Another user's lead with the same address is
never touched.

## 1. Lead import (XLSX)

Leads are imported from **Excel Open XML workbooks (`.xlsx`)** — the format
produced by Microsoft Excel, Google Sheets export and LibreOffice Calc.

CSV is **not** a supported import format. The previous CSV importer has been
removed.

### Accepted and rejected files

| Input | Result |
| --- | --- |
| `.xlsx` | Accepted |
| `.csv` | Rejected — "save the file as an Excel workbook (.xlsx)" |
| `.xls` | Rejected — legacy format |
| `.xlsm` | Rejected — macro-enabled workbooks |
| `.xlsb`, `.ods`, `.numbers`, `.txt` | Rejected with a format-specific message |
| Password-protected / encrypted | Rejected — cannot be read |
| Empty file, or no usable worksheet | Rejected |
| Larger than **5 MB** | Rejected |
| More than **500 data rows** (header excluded) | Rejected |

The first non-empty worksheet is used by default. If a workbook has more than
one worksheet with data, a **worksheet selector** appears before mapping.

### Columns

**Required:** Email.
**Optional:** First Name, Last Name, Company, Phone, LinkedIn URL, Notes.

Headers are matched case-insensitively, ignoring spaces, underscores, hyphens
and dots — so `email`, `Email Address`, `first name`, `first_name`, `FIRSTNAME`,
`linkedin`, `LinkedIn URL` and `linkedin_url` all resolve. Anything unmatched
can be mapped by hand, or ignored.

### Normalization and safety

- Whitespace is trimmed; email addresses are lowercased.
- Control characters are stripped from every cell.
- Name and company capitalization is preserved as typed.
- LinkedIn URLs are accepted only when they parse as `http` or `https`;
  anything else (including `javascript:` and `data:`) is discarded.
- Imported content is always rendered as React text. It is never injected as
  HTML.

### Formulas are never evaluated

The parser reads stored cell values only; it does not compute formulas and does
not run macros.

Detection is based on **workbook metadata, not on the text**. A formula cell in
an .xlsx file looks like this:

```xml
<c r="A2" t="str"><f>CONCATENATE(B2,"@example.com")</f><v>a@example.com</v></c>
```

The value parser hands that back as the plain string `a@example.com`, so judging
by the text alone (does it start with `=`) would miss every formula that has a
cached result — which is the normal case for a workbook saved by Excel. Instead
the worksheet XML is read directly and every cell carrying an `<f>` element is
recorded. A **required** field backed by a formula is rejected with "Cell
contains a formula instead of a plain value", *regardless of how valid its
cached result looks*. A formula with no cached value is rejected too.

Text that merely begins with `=` in a required cell is also rejected, so a
formula typed as text is not treated as an address.

### Archive limits

Because an .xlsx file is a ZIP archive, the workbook is opened through a bounded
reader (`lib/xlsx/zip.ts`) before anything is parsed. Entry count, per-entry
uncompressed size, total uncompressed size and compression ratio are all capped,
and the caps are enforced *while* decompressing, so a small file that expands
enormously ("zip bomb") is refused part-way rather than after the fact.

### Email validation is syntax-only

Phase 4 validates the *shape* of an address. It does **not** check that a
mailbox exists — domain and MX verification belong to the real backend, so no
claim about deliverability is made here.

Each row is classified as exactly one of: valid, missing email, invalid format,
duplicate inside the workbook, or duplicate already owned by the target user.

## 2. Per-user duplicate rules

A duplicate is keyed on:

```
workspaceId + brandId + ownerId + normalizedEmail
```

This supersedes both the earlier workspace-wide rule and the per-owner rule that
preceded the Brand layer.

- The same user cannot own the same address twice **in the same brand**.
- **Different users in the same workspace may each own the same address.** This
  is allowed, not an error.
- **The same user may own the same address under two different brands.** Also
  allowed: approaching a company for Tetragenuis and for TETRCPA are different
  business relationships, with different senders, history and replies.
- Another user's lead is never deleted, merged, skipped or modified to resolve a
  conflict.
- A regular user imports only for themselves.
- An admin may pick a target user; duplicates are then checked against **that
  user's** leads.
- An admin additionally sees a **non-blocking warning** when another user in the
  workspace already owns the address. The warning carries the address only — no
  lead details and no owner identity.
- A regular user is never told anything about another user's leads.
- **Reassignment** to a user who would end up with a duplicate is blocked with an
  explanation; neither lead is changed.

## 3. Import → review → approval

1. Upload the workbook.
2. Select a worksheet (only when there is more than one).
3. Confirm or adjust the column mapping.
4. Rows are validated; row-level errors can be inspected before anything is
   written.
5. The summary reports **total rows, valid, invalid, duplicate in file,
   duplicate for user, imported and skipped**.
6. Confirm the import.
7. A batch is created in `READY_FOR_REVIEW`.

**No email is created or sent during import.**

### Review wizard

Leads → Template → Copy → Personalization preview → Sender → Schedule →
Summary.

- Choosing a template **copies** its subject and body onto the batch. Editing
  them afterwards changes the batch only; the source template is untouched.
- The preview renders the message for the first few real leads in the batch.
- The assigned sender is confirmed explicitly.
- A send date and time is chosen.
- Nothing is approved or scheduled until the single **"Approve and schedule"**
  action on the summary step.

Owners can pause or cancel their own batches. Admins can inspect and manage any
batch in the workspace.

### Batch states

| State | Meaning |
| --- | --- |
| `DRAFT` | Created, not yet prepared |
| `READY_FOR_REVIEW` | Waiting for template, sender and schedule |
| `APPROVED` | Approved, awaiting scheduling |
| `SCHEDULED` | Approved and queued for its send time |
| `SENDING` | Simulated sending in progress |
| `PAUSED_SENDER_CHANGE_REQUIRED` | Daily sender limit hit; manual sender change needed |
| `PAUSED_BY_USER` | Paused by its owner |
| `COMPLETED` | All eligible recipients processed |
| `CANCELLED` | Cancelled; nothing further will be sent |

## 4. Default sender accounts

Every regular user must have a default sender assigned before they can approve a
batch.

- A user may send **only** through a sender assigned to them.
- Another user's sender is never used, and is never even listed for them.
- The current default sender is shown during batch review.
- With no active default sender, **approval is blocked** and the message
  explains that an admin must assign or activate one.
- Admins assign and change each member's default sender in
  **Settings → Members**. Assigning a sender also transfers it to that member.
- Changing a default sender **never rewrites historical email attribution** —
  past emails keep the sender they were actually sent from.

## 5. Pause after 10 successful emails

The threshold is `SENDER_DAILY_SUCCESS_THRESHOLD` in
`lib/workflow/constants.ts` — currently **10** — so it can be changed in one
place.

Counted per:

```
workspace + user + sender account + workspace calendar day
```

Only sends the provider **accepted** increment the counter. Failed, bounced,
suppressed, unsubscribed, invalid, skipped and cancelled recipients do not.

On reaching the threshold with recipients still pending:

- The batch pauses into `PAUSED_SENDER_CHANGE_REQUIRED`.
- **The sender is never rotated automatically.**
- A high-priority notification is raised.
- The user manually selects another sender assigned to them, or waits for the
  daily reset.
- Pausing and cancelling remain available.
- Resuming requires either a valid manual sender change or a sender that is
  back under the threshold.

This is simulated frontend behaviour. No real email is sent, and no timer, cron
or background job is started — the simulated send advances only when explicitly
triggered from the batch screen.

## 6. Notifications

A bell in the top bar shows an unread badge and a dropdown panel;
`/notifications` is the full page with all/unread, type and severity filters,
mark-one-read and mark-all-read, plus deep links into the related lead, email,
reply, batch, campaign or settings page.

Events: import completed · invalid or duplicate rows · batch ready for review ·
batch approved · scheduled sending started · ten-email threshold reached ·
sender change required · sender changed · email failure · new reply · bounce ·
unsubscribe · batch completed · admin security or job warning.

Visibility:

- A **USER** sees only notifications tied to their own records and actions.
- An **ADMIN** sees workspace-wide notifications, which name the responsible
  user.
- Admin copies are **separate records**, so a member's list can never contain
  another user's notification text.
- Each event carries a `dedupeKey`; a repeat for the same recipient is dropped.

## 7. Email and reply ownership

Every mock email retains `workspaceId`, `sentByUserId`, `ownerId`,
`senderAccountId`, `leadId`, `campaignId` or `batchId` where applicable, and a
`providerMessageId`.

Every reply references the exact email log and provider message id it answers.

- **Replies are never matched by email address alone.**
- The same lead address can exist under several users without their replies
  mixing.
- A user sees replies to emails sent for their own leads; an admin sees all
  workspace replies together with the responsible user.
- Reply notifications link to the exact reply, email and lead.

## 8. USER vs ADMIN visibility

**Brand scope applies on top of everything in this table.** An `ADMIN` sees
every brand in their workspace; a `USER` sees only brands granted through
`BrandMembership`. "All in workspace" below therefore means *all, within the
brands the reader may access*. The two checks are independent: being assigned to
a brand never reveals another member's records inside it.

| | USER | ADMIN |
| --- | --- | --- |
| Brands | Assigned only | All in workspace |
| Leads | Own only, in assigned brands | All, in workspace brands |
| Campaigns / batches | Own only, in assigned brands | All, with owner labels and user filters |
| Email history | Own only, in assigned brands | All, in workspace brands |
| Replies | Own only, in assigned brands | All, with responsible user and brand |
| Follow-ups | Own only, in assigned brands | All, in workspace brands |
| Notifications | Own only | Workspace-wide, brand-filtered |
| Performance metrics | Own only | Every user, filterable |
| Sender accounts | Assigned only | All, plus assignment controls |
| Lead reassignment | No | Yes, and the new owner must have access to the lead's brand |

A member with **no** brand assignments sees no operational data at all.

Access is not enforced by hidden UI alone. The mock API handlers apply the same
rules:

- A record that exists but belongs to another user returns **404**, so a member
  cannot probe for its existence.
- **403** is returned for actions a member may never perform on any record —
  admin-only endpoints, filtering by another user, or requesting another user's
  performance data.

## 9. Admin per-user performance

The Performance tab of Settings (`/settings?tab=performance`, admin) shows, per user: leads owned, emails attempted,
emails accepted/sent, delivered, opened, replied, reply rate, bounced, failed,
pending follow-ups, and active batches/campaigns. Filterable by user, date range
and campaign.

A regular user opening the same page sees only their own row, and the API
refuses a request naming anyone else.

## 10. Stop conditions

A batch skips or pauses when: the lead replied, unsubscribed, bounced or
complained; the lead is invalid or suppressed; the sequence step was already
sent; the user paused the batch; the sender is inactive or missing; the sender
threshold was reached; or the scheduled time has not arrived. Each is surfaced
in the recipients table with a plain-language explanation.

## Automated verification

Two suites cover this workflow, both runnable offline with no database or
provider:

| Command | What it covers |
| --- | --- |
| `npm run test:unit` | Mock API handlers and the XLSX pipeline: parsing, limits, duplicates, ownership, batch states, sender threshold, notifications, performance. Uses genuine .xlsx fixtures built in `tests/fixtures/xlsx.ts`. |
| `npx playwright test` | The real UI in Chromium at 1440×900 and Pixel 5: upload wizard, batch review and approval, notifications, settings and team performance. |

The browser suite needs a dev server with `NEXT_PUBLIC_MOCK_MODE=true` and all
five safety controls false; point it at one with `PLAYWRIGHT_BASE_URL`.

Fixtures are written as real ZIP archives containing worksheet XML, so the
importer is exercised against the same bytes Excel would produce. A CSV renamed
to `.xlsx` is rejected on content, not on filename.

Cross-workspace isolation is covered by a second seeded tenant
(`ws_demo_0002`), which no user of the primary workspace may ever observe —
including an admin.

## Deferred to the backend phases

- Prisma models and migrations for batches, batch recipients, notifications and
  sender daily counters.
- Real server routes with the same ownership rules enforced server-side.
- Server-side XLSX parsing and validation (the browser parser is a convenience,
  not a trust boundary).
- Real scheduling and dispatch, and the real per-sender daily counter.
- Domain/MX validation of imported addresses.
- Real provider integration, reply ingestion and webhook handling.

### Additional Phase 5 requirements from this pass

- **Retention and deletion.** The backend must keep email logs and replies when
  a lead is deleted (for attribution and reporting) while cancelling scheduled
  work, and define a real retention/erasure policy. The mock simply keeps rows
  in memory.
- **Approval snapshots.** The immutable approved-sequence snapshot needs to be a
  stored, versioned record, so an edit after approval is auditable rather than
  just detectable.
- **Scheduling.** Due times, the "wait for the previous accepted send" rule and
  the per-recipient step state need a real scheduler with durable state and
  idempotency keys. Nothing here proves that behaviour.
- **Concurrency.** The mock is single-threaded. Two workers racing on the same
  recipient, or on the shared daily counter, is unproven and needs database-level
  locking or unique constraints.
- **External replies.** Manual reply records must stay clearly distinguishable
  from provider-confirmed inbound mail in the real inbox pipeline too.
- **Manual send parity.** The eligibility, attribution and threshold rules
  enforced here in the mock must be enforced server-side, not by the client.


## Frontend correction before Phase 6

The Replies navigation and plain-text conversation are available to both roles.
USER can read, reply to, qualify, handle and reopen their own leads' replies.
ADMIN sees current-workspace replies with the responsible lead owner and can
filter by owner. Needs attention and Handled views make Reopen reachable.
Reply content is not an admin-only feature. The API resolves the current actor
from the user record, applies workspace/owner scope, and returns 404 for
inaccessible lead details. Queue counts use the same authoritative actor.

Ownership remains the exact original provider message -> EmailLog -> lead ->
owner/workspace relationship, never recipient address matching. Duplicate
addresses under different users do not merge conversations. Manual reply records
remain separately identified. No ingestion, deduplication, notification ownership,
sending, sender eligibility, suppression or automation behavior changed.
The Reply composer displays stored conversation content while retaining the
existing one-off sending path and owner-specific sender eligibility checks;
this correction does not add provider-level email threading headers.

Mark handled sends nothing, changes no qualification or pipeline stage and never
restarts automation. Reopen only returns a reply to the attention queue. A new
reply becomes unhandled and continues to stop applicable automatic outreach.

### Shared overlay hierarchy

Both notification and More-actions panels portal to document.body through
useAnchoredOverlay. Ordinary content, sticky elements and navigation remain
below layer 300. Only one transient panel is active, so notifications and menus
cannot cover each other. Opening another panel dismisses the previous one.

- Transient menus/notifications: 300 (Tailwind z-menu / z-notification).
- Modal dialogs: 400 (z-modal); opening one dismisses transient panels.
- A menu opened inside a modal: 450 (--overlay-modal-menu).
- Confirmation dialogs: 500 (z-confirmation), above the modal and its menu.

Modals also portal to body. Only the top modal handles keyboard dismissal.
Anchored panels align to the trigger's right edge, clamp to the visual viewport,
flip above when needed, and update on resize, captured scroll and content resize.
Offscreen anchors dismiss their panel. Notification header/footer remain outside
the internally scrolling list. Action menus scroll when necessary.
Escape, outside click and action selection close panels; explicit dismissal
restores trigger focus. Tab can leave a nonmodal notification panel naturally.
Menus support Arrow keys, Home/End and native Enter/Space activation, close on
route changes, and preserve existing Delete confirmation flows on Leads.
ActionMenu consumers reviewed: Replies, Leads table and Lead detail.

### Light theme

app/globals.css owns RGB design tokens; tailwind.config.js maps shared utilities
to them, including opacity modifiers. Legacy hardcoded component colors now use
these shared values rather than introducing competing per-page palettes.

| Token | Color | Use |
| --- | --- | --- |
| bg | #F7F8FC | Application background |
| bg2 | #FFFFFF | Cards, panels, menus and dialogs |
| bg3 | #F3F1FF | Secondary surfaces, hover and preview panels |
| ink | #111827 | Headings, body and stat values |
| muted | #475569 | Secondary text and placeholders |
| border | #E2E8F0 | Dividers and panel boundaries |
| border2 | #94A3B8 | Stronger borders |
| accent / accent2 | #6D28D9 / #5B21B6 | Primary actions, links and hover |
| gold | #F4B41E | Decorative highlights; not light-surface body text |
| success | #047857 | Success |
| warning | #92400E | Warnings |
| danger | #B91C1C | Errors/destructive actions |

The sidebar retains #211D4D with readable pale navigation text and a gold active
indicator, font weight, outline and aria-current. Default surfaces are light;
there is no new theme toggle. Dashboard, tables, forms, import steps, batches,
campaigns, replies, follow-ups, senders, templates, activity, notifications,
performance, settings, onboarding, previews, toasts and public/auth forms use
the shared palette. Status labels preserve meaning and distinct colors.

Keyboard focus outlines are applied after Tailwind utilities so legacy
outline-none classes cannot suppress them. Inline outline suppression was
removed. Selected reply filters also use weight, underline and aria-pressed.
Main text and the semantic text colors meet 4.5:1 against the three primary
light surfaces by RGB contrast calculation. The muted token is intentionally
darker than #64748B, which falls below 4.5:1 on lavender. Gold is restricted to
highlights; stat values remain navy. This is token-level verification, not a
claim of complete rendered-interface accessibility conformance.

### Verification and remaining manual checks

Focused local verification: typecheck, lint, 78 selected unit tests (real routes
with in-memory I/O substitutes and development mock handlers), in-memory
Tailwind compilation, and git diff --check. The route regression tests cover
USER ownership, ADMIN workspace scope, forged workspace claims, foreign records,
owner filtering and handled views. Existing tests cover exact-message ownership,
notification links/deduplication, non-sending handling and automation stops.
No full Playwright suite, production build or development server was run.

Manual browser checks remain pending; no rendered interface was visually
inspected in this pass. Use development mock mode only:

1. On desktop and a narrow mobile viewport, open notifications over cards,
   charts, tables and sticky content. Scroll/resize and check right alignment,
   max height, list scrolling, badge, header, Mark all read and footer.
2. Use keyboard and pointer to open/close notifications, Tab through links,
   follow a reply deep link and mark all read without accidental dismissal.
3. Exercise More on Replies, Leads and Lead detail, including a last row near
   the viewport bottom and a horizontally scrolled table. Test arrows,
   Home/End, Enter/Space, Escape, outside click, focus return and route changes.
4. Open another overlay and a Delete confirmation. Check that only one menu is
   open, dialogs cover page overlays, focus stays in the top dialog, and
   cancelling Delete preserves the lead.
5. As USER, read a reply, open its conversation in Reply, qualify it, mark it
   handled, switch to Handled and reopen. As ADMIN, verify owner labels and
   filtering, and the correct owner's eligible sender choices.
6. Inspect all authenticated pages and public/auth forms for text, validation,
   disabled/loading/error/empty states, badges, charts, previews and keyboard
   focus. Check mobile sidebar navigation and 200% zoom for overflow.

Safety: no real .env access or modification, no database/provider connection,
no migrations/seeds, no live email/jobs, no dependency changes, no deployment
or push. Phase 0 guards remain unchanged; Phase 6 has not begun. Existing unit
service harnesses substitute database/provider I/O and may enable delivery only
inside their isolated fake test process; no live capability configuration changed.
