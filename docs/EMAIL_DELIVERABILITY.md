# Email Deliverability Guide

> **Status — 2026-12-16.** Gmail own-mailbox sending is built and was proven
> locally on 2026-12-16. The app is not deployed yet, so the DNS/webhook setup
> below still has to be done for whichever domain and providers production
> uses.

## Sending routes

- A connected Gmail sender uses its own mailbox. An expired or disconnected
  sender must reconnect. A Gmail failure never switches providers.
- Manual and scheduled outreach require the owner's connected Gmail mailbox.
- Resend handles account mail under separate transactional delivery controls.
- Historical records and reply matching remain available. The status
  endpoint accepts only signed Resend events in production.

---

## 1. Why own domain matters

Use an address on a verified domain for Resend. For a personal Gmail address, connect the mailbox directly.

---

## 2. SPF — authorise your senders

Publish the SPF record for the exact host shown in the Resend Domains dashboard. Check for an existing SPF policy on that host before making changes.

---

## 3. DKIM — sign outgoing mail

### Resend
1. Dashboard → **Domains** → **Add Domain**
2. Resend shows three DNS records (two CNAME for DKIM, one TXT for SPF/verification).
3. Add them all, then click **Verify Domain**.

DKIM records can take up to 48 hours to propagate, though usually minutes.

---

## 4. DMARC — set your policy

DMARC ties SPF and DKIM together and tells inbox providers what to do with failures.

```
_dmarc.yourcompany.com  TXT  "v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@yourcompany.com"
```

Start with `p=none` (monitor only) → move to `p=quarantine` once reports look clean →
eventually `p=reject` for maximum protection.

---

## 5. Sender warm-up

The sender cap is the lower of the configured daily limit and the current
ramp limit. Cold senders have a cap of 10 and warming senders have a cap
of 25. Warm senders retain their configured daily limit.

---

## 6. Bounce and complaint handling

Bounces and complaints are processed automatically via the webhook endpoint:

```
POST /api/webhooks/email?provider=resend
```

Configure the status URL in the Resend dashboard.
Dashboard → **Webhooks** → **Add endpoint**
- URL: `https://yourdomain.com/api/webhooks/email?provider=resend`
- Events to select: `email.bounced`, `email.complained`
- Copy the signing secret into `RESEND_WEBHOOK_SECRET`

**What happens on a hard bounce or complaint:**
1. The recipient email is added to the workspace suppression list (`EmailSuppression`).
2. The matching Lead record has its `emailStatus` set to `bounced` or `complained`.
3. Future sends to that address in the same workspace are blocked before dispatch.

Soft bounces (mailbox full, temporary failure) are logged but do **not** trigger
suppression — a single transient failure is normal.

---

## 7. Pre-send validation

Before any email leaves the system, `sendEmail()` runs two checks:

1. **Format check** — strict RFC 5322 regex + 254-character maximum.
2. **DNS MX lookup** — confirms the recipient domain can actually receive mail.
   Results are cached per domain for 10 minutes to avoid hammering DNS during bulk sends.

Both checks fail open on infrastructure errors (transient DNS timeout, DB hiccup)
so a network blip never blocks a legitimate send.

---

## 8. Common issues

| Symptom | Likely cause | Fix |
|---|---|---|
| Emails landing in spam | SPF/DKIM not set up | Add DNS records, verify in dashboard |
| `invalid_recipient` errors | Recipient email fails MX check | Import only real addresses; clean your list |
| `suppressed` errors | Prior hard bounce/complaint | Check Lead.emailStatus; clean list |
| Resend allowance exhausted | Daily or monthly cap reached | Review usage and the next reset before retrying |
| Missing Gmail connection | No active mailbox for this brand | Connect Gmail in Sender Accounts and check activation |
| Gmail send fails after ~7 days | Google app in Testing mode; refresh token expired | Reconnect the mailbox; verify/publish the Google app for a permanent fix |
| Gmail sender blocked | Grant expired or disconnected | Reconnect the original mailbox |

---

## 9. Tracking and transactional mail

**Open tracking** uses our own signed pixel (`/api/track/open/…`), so opens are
recorded whichever provider delivered the message. **Click tracking** (added
2026-12-16) rewrites outbound http(s) links through a signed redirect
(`/api/track/click/…`); the destination travels inside the signed token, so it
cannot be abused as an open redirect. Unsubscribe links and `mailto:`/`tel:`
links are **never** rewritten — opting out must not depend on a tracking hop.
Dashboard shows Open Rate and Click Rate; Email History has a **Clicked**
filter. Treat both as directional: Apple Mail Privacy inflates opens, and
corporate mail scanners click links automatically, inflating clicks.

**Transactional mail** (verify, password reset, welcome) goes through Resend.
Without a verified Resend domain it uses the sandbox sender
(`onboarding@resend.dev`), which **only delivers to the Resend account
owner** — password-reset mail therefore does not reach real users today.
Resend is the only account-email transport (Phase 1D); reaching real users
needs a verified Resend domain.

**Inbound replies** need Resend inbound configured (receiving domain + webhook
to `/api/webhooks/inbound` + `RESEND_INBOUND_*` env). Until then, replies are
recorded manually in the UI.

## Reply tracking and optional Gmail copies

Check **Replies** before activating an outreach batch. Configuration checks
only confirm that settings are present. Verify receiving DNS, a signed
`email.received` delivery to `/api/webhooks/inbound`, and a matched reply from
a controlled recipient. Confirm that pending steps stop. A direct email to the
Gmail address bypasses this route. Use **Record external reply** on the lead.

The last 24 hours of attributable processing, content and copy errors appear
on Replies. Members see their own errors and admins see workspace errors.
Check the provider delivery log for invalid signatures, events without a
matching token, or events that never reached the app. After correcting
configuration, inspect failed events before replaying them. Reviewing an
unmatched message alone does not stop follow-ups.

Copies are off by default. For consenting owners only, the deployment operator
can set `REPLY_FORWARDING_CONNECTION_IDS` to a comma-separated list of
`MailboxConnection.id` values from the intended workspace and set
`REPLY_FORWARDING_ENABLED=true`. Verify each connection's owner, address and
workspace before enrolling it. Remove the ID to revoke consent. Redeploy after
configuration changes. Account mail must also be enabled and Resend configured.
Keep receiving and mailbox domains separate to avoid forwarding loops.

Only new matched human replies with text are eligible. Copies are best-effort,
plain text (up to 20,000 characters), without attachments, and sent only to
the still-connected original Gmail address. Use Replies to respond. There is
no retry queue for copies. A copy failure does not undo the recorded reply.
