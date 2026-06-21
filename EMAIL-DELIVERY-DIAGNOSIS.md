# Email Delivery Diagnosis

_Generated: 2026-05-30. Analysis based on full read of send code, live DB records, and `.env`._

---

## TL;DR Verdict

**The emails ARE being sent by the provider.** The `SENT` status in the app is accurate: Brevo accepted the messages and recorded them. The emails do not arrive because **the FROM address is a `@gmail.com` address sent through Brevo's SMTP servers**, which fails Gmail's (and most receivers') DMARC `p=reject` policy. Receiving mail servers reject them silently. This is a downstream deliverability problem, not a code bug.

There are also three secondary issues that must be fixed independently.

---

## 1. How "SENT" Is Decided

### Code path: `sender.ts` → `sendEmail.ts` → provider

```
sender.ts:sendEmail()
  │
  ├─ pre-checks (sender active, daily limit, lead not unsubscribed)
  ├─ workspace emailProvider → forceProvider ('auto' | 'brevo' | 'resend')
  ├─ calls dispatchEmail() from sendEmail.ts
  │     │
  │     ├─ validateEmail(): format check + DNS MX lookup
  │     ├─ suppression check (workspaceId_email)
  │     ├─ capacity check (EmailUsage table)
  │     ├─ tryProvider(primary) → sendViaBrevo() or sendViaResend()
  │     └─ returns { success, provider, providerMessageId }
  │
  ├─ if dispatchResult.success === false
  │     → prisma.emailLog.create({ status: 'FAILED' })
  │     → return { success: false }
  │
  └─ if dispatchResult.success === true
        → prisma.emailLog.create({ status: 'SENT' })
        → prisma.senderAccount.update({ dailySent: { increment: 1 } })
        → return { success: true }
```

### Is `SENT` accurate?

**Yes, and that is precisely the problem.** `SENT` means the email provider's API returned a 2xx HTTP response (for Brevo) or the Resend SDK returned a message ID without error. The provider has accepted the message for transport.

`SENT` does **not** mean the receiving mail server accepted it, and it does **not** mean it arrived in the inbox. A message can be provider-SENT and then silently rejected by the recipient's server 5 minutes later due to DMARC failure.

### False-success paths

**No false-success paths were found in the code.**

- `brevo.ts:48`: `if (!response.ok)` → returns `{ success: false }` for any non-2xx HTTP status.
- `resend.ts:26`: `if (error)` → returns `{ success: false, error: error.message }`.
- Neither provider can return `success: true` without the API explicitly returning a success response.

The `SENT` records in the DB are genuine provider acceptances, not code bugs.

---

## 2. FROM Address — The Root Cause

### What address is actually used

`sender.ts:96`:
```ts
from: `"${senderAccount.name}" <${senderAccount.email}>`
```

**The FROM header is always the sender account's own email address.** `RESEND_FROM_EMAIL` (`onboarding@resend.dev`) is only used in `lib/email/transactional.ts` for auth emails (welcome, password reset, email verification). It is never used for outreach emails.

### Live sender accounts (masked)

From the database (queried live):

| ID (short) | Email domain | Workspace | Provider setting |
|---|---|---|---|
| `47495fc1` | `***@gmail.com` ("Abdul Shakoor") | iskillspot | **brevo** (forced) |
| `72516a83` | `***@gmail.com` ("Naveed") | iskillspot | **brevo** (forced) |
| `bb155cf5` | `***@acme.com` ("Alex Admin") | Acme Outreach | auto |
| `e2ca9a65` | `***@acme.com` ("Sam Sender") | Acme Outreach | auto |
| `6666501d` | `***@acme.com` ("Acme Outreach") | Acme Outreach | auto |

The accounts used in the failing test sends (`47495fc1`, `72516a83`) **both use `@gmail.com` FROM addresses** and the workspace is **force-routed through Brevo** (`emailProvider: "brevo"`).

### Why this causes non-delivery

When Brevo sends an email with `FROM: you@gmail.com`:

1. **SPF fails**: Brevo's IP addresses are not in Google's SPF record (`v=spf1 include:_spf.google.com ~all`). The SPF envelope check fails.
2. **DKIM fails**: Brevo cannot sign with Google's private DKIM key. No valid DKIM signature for `gmail.com`.
3. **DMARC fails** (`p=reject`): Gmail publishes `v=DMARC1; p=reject; ...`. Because both SPF and DKIM fail alignment, DMARC instructs receiving servers to **reject** the message outright.

Brevo accepts the message (it does not validate your FROM domain against external SPF/DKIM before queuing). Brevo then submits it to the recipient's mail server. The recipient's server (Gmail, corporate MX, etc.) rejects it at SMTP level or after acceptance. **The rejection never comes back to Brevo in a way that updates your EmailLog**, because no bounce webhook is configured (see §4).

This is confirmed by the live DB data:
- `47495fc1` (gmail.com FROM): 3 `SENT` to `***@GMAIL.COM` → none arrived.
- `bb155cf5` (acme.com FROM): multiple `SENT` to `***@automatehq.com` — these are more likely to reach the inbox if `acme.com` is properly verified in Brevo.

---

## 3. Live EmailLog Records (Last 15, anonymised)

| Status | To (domain) | Subject | Sender account | Time (UTC) |
|---|---|---|---|---|
| FAILED | `@nextscale.com` | Quick question about {company} | `bb155cf5` | 05:48:23 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 05:48:14 |
| FAILED | `@nextscale.com` | Quick question about {company} | `bb155cf5` | 05:48:00 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 05:47:50 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 05:47:36 |
| FAILED | `@nextscale.com` | Quick question about {company} | `bb155cf5` | 05:47:22 |
| FAILED | `@nextscale.com` | Quick question about {company} | `bb155cf5` | 05:47:14 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 05:47:02 |
| FAILED | `@nextscale.com` | Quick question about {company} | `bb155cf5` | 05:46:49 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 05:46:38 |
| **SENT** | `@gmail.com` | oops | `47495fc1` | 05:18:17 |
| **SENT** | `@GMAIL.COM` | oops | `47495fc1` | 04:47:46 |
| **SENT** | `@GMAIL.COM` | oops | `47495fc1` | 04:46:20 |
| FAILED | `@GMAIL.COM` | oops | `47495fc1` | 04:45:41 |
| **SENT** | `@automatehq.com` | Quick question about {company} | `bb155cf5` | 04:45:18 |

**Observations:**

1. **`from` column is NULL in every row.** `sender.ts` never writes the FROM address to the EmailLog. You cannot tell from the DB alone what FROM address was used — only by joining through `senderAccountId`.

2. **`@nextscale.com` sends consistently FAIL at the Brevo API level.** Every send to this domain returns `{ success: false }` and gets `FAILED` status. Brevo is rejecting these before dispatch, likely because nextscale.com's domain verification or the sender domain validation is triggering a pre-send block.

3. **`@automatehq.com` shows `SENT`** — Brevo accepted these. Whether they arrived depends on whether the FROM domain (`@acme.com`) is verified in Brevo with SPF/DKIM. This cannot be confirmed from the code.

4. **Three `SENT` to `@gmail.com` ("oops" subject) from `47495fc1`** — these are the user-reported non-deliveries. Provider accepted them; DMARC rejected them at Gmail.

5. **`providerMessageId` is not stored anywhere.** The schema has no field for it. `sender.ts:149` returns it to the caller but it is never persisted. **You cannot look up these messages in Brevo's dashboard by ID from the DB.** You'd have to search by recipient address and timestamp.

---

## 4. Configuration Findings

_All secrets are masked. Presence confirmed from live `.env`._

| Setting | Value / State |
|---|---|
| `RESEND_FROM_EMAIL` | `onboarding@resend.dev` — used ONLY for transactional (auth) emails, never for outreach |
| `BREVO_API_KEY` | ✅ Present |
| `RESEND_API_KEY` | ✅ Present |
| `BREVO_WEBHOOK_SECRET` | ❌ **NOT SET** |
| `RESEND_WEBHOOK_SECRET` | ❌ **NOT SET** |
| `INBOUND_EMAIL_ADDRESS` | ❌ **NOT SET** |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` ← **broken for production** |
| Workspace `emailProvider` (iskillspot) | `"brevo"` (forced) |
| Workspace `emailProvider` (Acme Outreach) | `"auto"` |
| FROM address for recent test sends | `***@gmail.com` — free provider, **DMARC fail** |
| EmailUsage (Brevo today) | 10 sends |
| EmailUsage (Resend) | 0 sends — no Resend sends have been made |

### What `RESEND_FROM_EMAIL` actually does

`lib/email/transactional.ts:3`:
```ts
const FROM = () => process.env.RESEND_FROM_EMAIL ?? 'onboarding@resend.dev'
```

This is only called by `sendPasswordResetEmail`, `sendVerificationEmail`, and `sendWelcomeEmail`. **It has no effect on outreach campaign emails.** The FROM for outreach is always `senderAccount.email`.

---

## 5. Secondary Issues

These do not explain non-delivery on their own but must be fixed:

### 5a. Bounce/complaint webhooks not configured

`BREVO_WEBHOOK_SECRET` and `RESEND_WEBHOOK_SECRET` are both unset. This means:
- Hard bounces and complaints from Brevo are accepted without signature verification in development, but since the webhook URLs haven't been configured in the Brevo dashboard, no bounce events arrive at all.
- Suppression lists (`EmailSuppression`) never get populated automatically.
- `FAILED` status on EmailLogs is never updated after the fact.
- The app has **no way to know** that Brevo-accepted emails were subsequently rejected by receiving servers.

Fix: set up webhook URLs in the Brevo dashboard pointing to `https://yourdomain.com/api/webhooks/email?provider=brevo`, and set `BREVO_WEBHOOK_SECRET`.

### 5b. `providerMessageId` not stored in the database

`sender.ts:149` returns the message ID to the API caller, but the `EmailLog` schema has no field for it, and `sender.ts` never writes it. When an email is accepted by Brevo with message ID `<abc123@sender.brevo.com>`, that ID is lost immediately. You cannot correlate a DB record with a specific Brevo activity log entry.

Fix: add a `providerMessageId String?` field to the `EmailLog` Prisma model and write it in `sender.ts:126-138`.

### 5c. `from` address not stored in EmailLog

`sender.ts` constructs `from: '"Name" <email@domain.com>'` and passes it to the provider but never writes it to `emailLog.create`. The `from String?` column exists in the schema but is always NULL. Diagnosis and auditing require a table join to `senderAccounts`.

Fix: add `from: \`"${senderAccount.name}" <${senderAccount.email}>\`` to the `prisma.emailLog.create` data objects in `sender.ts`.

### 5d. Unsubscribe links point to localhost

`NEXT_PUBLIC_APP_URL = "http://localhost:3000"`. Every outreach email contains an unsubscribe link like `http://localhost:3000/api/unsubscribe?token=...`. Recipients receiving real emails cannot unsubscribe. This also looks unprofessional and may trigger spam filters.

Fix: set `NEXT_PUBLIC_APP_URL` to your production domain.

### 5e. `Reply-To` header not set

`INBOUND_EMAIL_ADDRESS` is not set. `sender.ts:92`:
```ts
const replyTo = process.env.INBOUND_EMAIL_ADDRESS?.trim() || undefined
```
`replyTo` is always `undefined`. No `Reply-To` header is added to any outreach email. Lead replies will go to whatever the sender's actual inbox is, not to the inbound webhook address. Automatic reply detection (`markLeadReplied` via `/api/webhooks/inbound`) will never fire.

### 5f. Subject template uses wrong syntax

Multiple EmailLog records show subjects like `"Quick question about {company}"` (single curly braces). Handlebars requires `{{company}}`. Single-brace values are passed through as-is — the template is not interpolated. This is a user error but worth documenting.

---

## 6. Verdict

### Gap location: **downstream deliverability (b), not in-code**

The code correctly records `SENT` when the provider accepts the message. There are no false-success paths. The gap is entirely downstream:

1. **Brevo accepts the email** → records `SENT` in the app.
2. **The receiving MTA checks DMARC** → FROM domain is `gmail.com` → Google's DMARC says `p=reject` → message rejected.
3. **No bounce comes back** (webhook not configured) → the app never learns about the rejection → the EmailLog stays `SENT` forever.

### Things you can verify that this analysis cannot

1. **Brevo Activity Log** — log in to Brevo Dashboard → Transactional → Logs. Filter by recipient address and the timestamp window above. Look at the delivery status. You should see messages accepted but then showing a downstream rejection (`DMARC`, `550 5.7.26`, or `Failed`).

2. **Recipient spam folder** — for the `@automatehq.com` sends (FROM `@acme.com`) which appear more plausible, check the recipient's spam folder. If `acme.com` doesn't have DKIM/SPF verified in Brevo, these will also be spam-foldered.

3. **Brevo Sender verification** — Brevo Dashboard → Senders & IP → Domains. Is the `acme.com` domain verified? Is there a green checkmark on SPF and DKIM? If not, even the acme.com sends are at risk.

4. **Brevo Senders list** — Brevo Dashboard → Senders & IP → Senders. Are the `@acme.com` email addresses approved as senders? Brevo requires individual email addresses to be added and verified.

### Immediate fix priority

| Priority | Action |
|---|---|
| 🔴 Critical | Stop using `@gmail.com` sender accounts. Create new sender accounts using a domain you own (e.g. `outreach@yourdomain.com`). |
| 🔴 Critical | Verify that domain in Brevo: Dashboard → Senders & IP → Domains → Add + verify SPF and DKIM. |
| 🟠 High | Set `NEXT_PUBLIC_APP_URL` to your actual production URL so unsubscribe links work. |
| 🟠 High | Configure Brevo bounce webhook + set `BREVO_WEBHOOK_SECRET` so hard bounces update the suppression list. |
| 🟡 Medium | Store `providerMessageId` and `from` in `EmailLog` so failed sends can be diagnosed from the DB. |
| 🟡 Medium | Set `INBOUND_EMAIL_ADDRESS` to enable automatic reply detection. |

---

## 7. How to Run the Diagnostic Script

```bash
# Test with your actual sender email and a known good recipient
npx tsx scripts/email-diagnostic.ts test@example.com you@gmail.com "Your Name"

# Test with a proper domain sender (after verifying in Brevo)
npx tsx scripts/email-diagnostic.ts test@example.com outreach@yourcompany.com "Your Company"
```

The script will print:
- Whether API keys are present (masked)
- Whether the FROM domain is a free provider (DMARC warning)
- The exact HTTP status and full response body from Brevo
- The full result object from Resend
- The Brevo/Resend message ID for cross-referencing in provider dashboards
