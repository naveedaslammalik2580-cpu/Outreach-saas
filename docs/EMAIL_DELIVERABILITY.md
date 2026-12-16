# Email Deliverability Guide

> **Status — 2026-12-16.** Gmail own-mailbox sending is built and was proven
> locally on 2026-12-16. The app is not deployed yet, so the DNS/webhook setup
> below still has to be done for whichever domain and providers production
> uses.

Sending routes, in order:

1. **Connected Gmail mailbox** — if the sender account's owner has connected
   their Gmail (OAuth, send-only `gmail.send` scope, connected email must match
   the sender exactly), mail goes through that mailbox **only**. No silent
   Brevo/Resend fallback: a Gmail rejection is reported as a failure.
2. **Brevo → Resend** — senders with no connected Gmail use Brevo (primary)
   with Resend fallback. Both are HTTP-API providers; you do not configure
   SMTP for outreach. (SMTP is only the *planned* route for password-reset
   mail — see §9.)

For Gmail-sent mail, Google handles SPF/DKIM/DMARC for the mailbox domain —
§§2–4 below apply to Brevo/Resend sending from your own domain. Gmail caveats:
the Google app is in **Testing** mode (100 test users, refresh tokens expire
after 7 days, so senders must reconnect weekly until the app is verified), and
Gmail's own per-account sending limits apply on top of the sender's
`dailyLimit`.

---

## 1. Why own domain matters

Free provider addresses (`@gmail.com`, `@yahoo.com`, `@outlook.com`) fail SPF alignment checks
because the sending domain (Brevo/Resend infrastructure) doesn't match the envelope sender.
Inbox providers will either reject the mail or route it to spam.

**Use a domain you own** — e.g. `outreach@yourcompany.com` — set as the `email` field on your
Sender Account. Then authenticate that domain in both Brevo and Resend dashboards.

---

## 2. SPF — authorise your senders

Add a TXT record to your DNS zone. If you send through both Brevo and Resend:

```
v=spf1 include:spf.sendinblue.com include:amazonses.com ~all
```

> Resend routes through Amazon SES infrastructure. Check your Resend dashboard →
> **Domains** for the exact include value if it differs.

One SPF record per domain; merge all includes into a single record.

---

## 3. DKIM — sign outgoing mail

### Brevo
1. Dashboard → **Senders & IP** → **Domains** → **Add a domain**
2. Brevo generates a `CNAME` or `TXT` record like:
   ```
   mail._domainkey.yourcompany.com  CNAME  yourcompany.com._domainkey.sendinblue.com.
   ```
3. Add it to your DNS zone and click **Verify**.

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

Fresh IP/domain combinations are unknown to inbox providers. Start slow:

- Week 1: ≤ 50 emails/day
- Week 2: ≤ 150 emails/day
- Week 3+: ≤ 300/day (Brevo free tier cap)

The `dailyLimit` field on Sender Account enforces a per-account ceiling. Set it low
for new accounts and increase it weekly. The `warmupStatus` field (`COLD → WARMING → WARM`)
is shown on the sender account and adjusted by the warm-up checker job — which
only runs while the server process (and its in-process cron) is up.

---

## 6. Bounce and complaint handling

Bounces and complaints are processed automatically via the webhook endpoint:

```
POST /api/webhooks/email?provider=brevo
POST /api/webhooks/email?provider=resend
```

Configure these URLs in your provider dashboards:

### Brevo
Dashboard → **Transactional** → **Webhooks** → **Add a webhook**
- URL: `https://yourdomain.com/api/webhooks/email?provider=brevo`
- Events to select: **Hard Bounce**, **Spam**
- Set the same value as `BREVO_WEBHOOK_SECRET` in **Secret** field

### Resend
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
| All providers exhausted | Hit daily/monthly limits | Raise `BREVO_DAILY_LIMIT` / `RESEND_MONTHLY_LIMIT` or upgrade plan |
| Gmail.com FROM address via Brevo/Resend | Free provider in Sender Account, no mailbox connected | Connect that Gmail mailbox (own-mailbox sending), or change to an owned-domain email |
| Gmail send fails after ~7 days | Google app in Testing mode; refresh token expired | Reconnect the mailbox; verify/publish the Google app for a permanent fix |
| Connected sender's mail not falling back | By design | Gmail-connected senders never fall back to Brevo/Resend; fix or disconnect the mailbox |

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
Decision (2026-12-16): no Resend domain verification; the planned fix is a
free mailbox on our own domain with SMTP sending for reset mail. **Planned,
not built.**

**Inbound replies** need Resend inbound configured (receiving domain + webhook
to `/api/webhooks/inbound` + `RESEND_INBOUND_*` env). Until then, replies are
recorded manually in the UI.
