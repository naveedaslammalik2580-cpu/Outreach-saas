# Outreach workflow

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
workspaceId + ownerId + normalizedEmail
```

This supersedes the earlier workspace-wide rule.

- The same user cannot own the same address twice.
- **Different users in the same workspace may each own the same address.** This
  is allowed, not an error.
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

| | USER | ADMIN |
| --- | --- | --- |
| Leads | Own only | All in workspace |
| Campaigns / batches | Own only | All, with owner labels and user filters |
| Email history | Own only | All |
| Replies | Own only | All, with responsible user |
| Follow-ups | Own only | All |
| Notifications | Own only | Workspace-wide |
| Performance metrics | Own only | Every user, filterable |
| Sender accounts | Assigned only | All, plus assignment controls |
| Lead reassignment | No | Yes |

Access is not enforced by hidden UI alone. The mock API handlers apply the same
rules:

- A record that exists but belongs to another user returns **404**, so a member
  cannot probe for its existence.
- **403** is returned for actions a member may never perform on any record —
  admin-only endpoints, filtering by another user, or requesting another user's
  performance data.

## 9. Admin per-user performance

`/team-performance` (admin) shows, per user: leads owned, emails attempted,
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
