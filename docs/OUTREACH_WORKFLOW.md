# Outreach workflow

> **Status — updated 2026-12-16.** This describes the live mechanics as built:
> real database (Supabase, Mumbai), real sending, no mock mode. Gmail
> own-mailbox sending was proven locally on 2026-12-16; the app is not deployed
> yet (Vercel disconnected from GitHub, and in-process `node-cron` jobs will
> not work on serverless as-is).
>
> **Everything below is scoped by brand as well as workspace and owner.**
> Wherever this document says a record is visible workspace-wide, read it as
> *within the brands the reader may access* (§2 and §8 state the brand rules
> outright).
>
> UI shape: compact, tabbed screens — Outreach (batches/campaigns/follow-ups/
> email history), Resources (templates/senders), Settings (admin-only:
> Brands/Team/Performance/Settings). Title in the top bar, one primary button
> in the tabs row, no explanatory lines.

How leads get from a spreadsheet into a reviewed, approved, scheduled batch —
and what stops sending along the way.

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

### Scheduling rules

- A follow-up's clock starts at the **previous accepted send**, not at import.
- A later step never runs while an earlier one is unresolved.
- Repeated send-due calls cannot send a step twice — each step leaves
  `PENDING` exactly once.
- A reply, unsubscribe, complaint or bounce stops **all** the lead's remaining
  cold-outreach steps.
- Pauses, sender eligibility, the daily threshold and the schedule are all
  respected.
- A batch is `COMPLETED` only when every recipient's whole sequence is terminal
  — not when the initial emails have gone out.

## 0e. Deletion and history

Deleting a lead asks for confirmation, cancels its pending steps, and removes
its tasks and campaign membership. It deliberately **keeps** email logs and
replies, so send history, attribution and reply counts stay truthful; historical
views tolerate a missing lead. Another user's lead with the same address is
never touched.

## 1. Lead import (XLSX and CSV)

Leads are imported with the **Import Leads** button from **Excel Open XML
workbooks (`.xlsx`)** or **CSV files (`.csv`)** — the formats produced by
Microsoft Excel, Google Sheets export and LibreOffice Calc. Both go through
the same column mapping, validation, duplicate rules, server-side preview and
batch flow; there is no separate CSV path to keep in sync.

### Accepted and rejected files

| Input | Result |
| --- | --- |
| `.xlsx` | Accepted |
| `.csv` | Accepted — comma, semicolon or tab delimited, quoted fields supported |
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

Import validates the *shape* of an address. It does **not** check that a
mailbox exists, so no claim about deliverability is made at import time.
(Format + MX checks run later, at send time — see
[EMAIL_DELIVERABILITY.md](EMAIL_DELIVERABILITY.md).)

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
| `SENDING` | Sending in progress |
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

## 4b. Sending routes and tracking

Which provider a send uses depends on the sender account:

- **Connected Gmail mailbox → Gmail only.** Each sender's owner can connect
  their own Gmail via OAuth (send-only `gmail.send` scope; the connected
  Google email must match the sender account exactly; refresh token stored
  encrypted). A connected sender's mail goes through that mailbox alone —
  **no silent Brevo/Resend fallback**. Proven locally 2026-12-16. Caveat: the
  Google app is in Testing mode (100 test users, 7-day refresh-token expiry),
  so connections need periodic reconnect until the app is verified.
- **No connected mailbox → Brevo, then Resend** as fallback.

**Open and click tracking are both built.** Opens use a signed pixel; clicks
rewrite outbound http(s) links through a signed redirect. Unsubscribe and
`mailto:` links are never rewritten. The dashboard shows Open Rate and Click
Rate, and Email History has a **Clicked** filter. Scanner/gateway clicks and
Apple Mail Privacy opens can inflate both — directional only.

## 5. Daily sender and campaign limits

The enforced daily limit for a sender account is
`min(sender.dailyLimit, warmup ramp)` — ramp in `lib/workflow/constants.ts`:
**COLD 10/day, WARMING 25/day, WARM governed by `dailyLimit` alone**. A
campaign send must also fit inside the campaign's own `dailyLimit` for the
day. Both counters are reserved atomically before the provider is called.

Counted per:

```
workspace + sender account + workspace calendar day   (shared across users)
workspace + campaign + workspace calendar day         (campaign sends only)
```

The sender counter is shared by every user sending through that sender —
the allowance belongs to the mailbox, not to each member. Capacity is
released only on a definite provider rejection; accepted and uncertain
sends keep it. Failed, bounced, suppressed, unsubscribed, invalid, skipped
and cancelled recipients do not consume it.

On reaching the sender limit with recipients still pending:

- The batch pauses into `PAUSED_SENDER_CHANGE_REQUIRED`.
- **The sender is never rotated automatically.**
- A high-priority notification is raised.
- The user manually selects another sender assigned to them, or waits for the
  daily reset.
- Pausing and cancelling remain available.
- Resuming requires either a valid manual sender change or a sender that is
  back under the limit.

This is enforced server-side on real sends. Due sequence steps are picked up
by the background scheduler (`node-cron`, in-process — it only runs while a
server process stays up, and will not work on Vercel serverless as-is).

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

Every email retains `workspaceId`, `sentByUserId`, `ownerId`,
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

Access is not enforced by hidden UI alone. The API handlers apply the same
rules:

- A record that exists but belongs to another user returns **404**, so a member
  cannot probe for its existence.
- **403** is returned for actions a member may never perform on any record —
  admin-only endpoints, filtering by another user, or requesting another user's
  performance data.

## 9. Performance

**Settings → Performance** (`/settings?tab=performance`) is admin-only and
shows, per user: leads owned, emails attempted, emails accepted/sent —
**with a Gmail / Brevo / Resend provider breakdown** — delivered, opened,
replied, reply rate, bounced, failed, pending follow-ups, and active
batches/campaigns. Filterable by user, date range and campaign.

Regular users do not open Settings; they see their own **My Performance** on
the dashboard, and the API refuses a request naming anyone else.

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
| `npm run test:unit` | Service/route handlers and the import pipeline: parsing (.xlsx and .csv), limits, duplicates, ownership, batch states, sender threshold, notifications, performance, Gmail routing, tracking tokens. Uses genuine .xlsx fixtures built in `tests/fixtures/xlsx.ts`. |
| `npm run test:db` | Real-database behaviour (`tests/db/`). |
| `npx playwright test` | Browser specs (`tests/browser/`) — manual only, no CI. |

Point the browser suite at a dev server with `PLAYWRIGHT_BASE_URL`. See
[TESTING.md](TESTING.md) for what each layer does and does not prove.

Fixtures are written as real ZIP archives containing worksheet XML, so the
importer is exercised against the same bytes Excel would produce. A CSV renamed
to `.xlsx` is rejected on content, not on filename.

Cross-workspace isolation is covered by a second seeded tenant
(`ws_demo_0002`), which no user of the primary workspace may ever observe —
including an admin.

## Current implementation notes

- **Backend is real.** Batches, recipients, notifications, sender daily
  counters, approval snapshots (stored fingerprint; a material edit after
  approval stops unsent steps until re-approved), scheduling, dispatch,
  provider integration, webhooks and reply ingestion are all server-side with
  the ownership rules above enforced in the API, not the client.
- **Scheduling** is `node-cron` inside the server process
  (`lib/jobs/scheduler.ts`: send-campaigns every 5 min, sequence-worker
  every 5 min — queues due follow-up steps and sends them, so approved
  sequences no longer depend on the manual "send due" button — retries every
  15 min, warm-up hourly, daily-limit reset at midnight), gated by
  `BACKGROUND_JOBS_ENABLED`. It only runs while a server stays up and **will
  not work on Vercel serverless as-is** — fix before deploying.
- **Retention:** deleting a lead keeps email logs and replies for attribution
  (§0e). A formal retention/erasure policy is still undefined.
- **Concurrency** (two workers racing one recipient or the shared daily
  counter) relies on conditional updates/leases in code; it has not been
  proven under real parallel database connections.
- **Manual replies** stay distinguishable (`source: MANUAL`) from
  provider-confirmed inbound mail. Inbound ingestion needs Resend inbound
  configured; without it, replies are recorded by hand.
- **Members:** admins invite by email (Settings → Team) with a role and brand
  assignment; the invitee sets their own password from a single-use,
  7-day link (only its hash is stored, it is never returned by the API).
  Pending invites can be resent (rotates the token) or revoked. No 2FA.
- **Billing:** `Plan` (`FREE`/`PRO`/`ENTERPRISE`) is a label only — no Stripe,
  no enforced limits. Internal tool vs sellable SaaS is undecided.

### Overlay and theme conventions

Notification and More-actions panels portal to `document.body` through
`useAnchoredOverlay`; only one transient panel is active at a time. Layers:
transient menus/notifications 300, modal dialogs 400, a menu inside a modal
450, confirmation dialogs 500. Escape/outside-click/action selection close
panels; explicit dismissal restores trigger focus.

`app/globals.css` owns the RGB design tokens; `tailwind.config.js` maps shared
utilities to them. Light theme by default, no theme toggle; the sidebar keeps
its dark navy. Use the shared tokens rather than hardcoding component colours.
