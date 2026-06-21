# COMPLETENESS-AUDIT.md

_Audit date: 2026-05-29. Read-only. Every claim cites a file path and line._

---

## Summary Verdict

**Overall completeness: ~78%**

The backend is production-capable for its core loop (register → add leads → create campaign → send emails → receive webhooks → follow-up) but has five meaningful gaps that must be closed before operating at any scale:

1. **Refresh tokens are not rotated** — a stolen token remains valid forever until its 7-day TTL
2. **Brevo webhook fails open** — no Brevo secret → any POST is accepted as a legitimate webhook
3. **CSRF and Encryption modules are dead code** — both are implemented but imported by nothing; `admin/security` incorrectly reports `csrf.enabled: true`
4. **`FollowUpSequence` has no management API** — the model, dispatcher, and cron job exist; there is no route to create or configure sequences
5. **`sender-accounts/verify` does not test-send** — it only checks env var presence, not actual deliverability

Everything else — auth, CRUD, the email send chain, all six cron jobs, webhook signature verification for Resend, and workspaceId scoping across all 55 routes — is fully implemented and wired end-to-end.

---

## 1. Auth

### ✅ Register — `app/api/auth/register/route.ts`
Creates workspace + admin user in a single transaction. Rate-limited by IP via `consumeRateLimit('auth')` (line 13). Hashes password at 12 rounds (`lib/auth/password.ts` line 3). Generates access (15m) + refresh (7d) tokens, saves refresh to `RefreshToken` table (`lib/auth/session.ts:6`). Stores `verifyToken` + 24h expiry on user. Sends verification and welcome emails via `lib/email/transactional.ts`. Email send is wrapped in try/catch (line 82) so a transactional email failure does not block registration. Returns `verifyUrl` in dev responses (line 106).

### ✅ Login — `app/api/auth/login/route.ts`
Rate-limited by IP (line 22). Calls `getUserByEmail` (line 43) then `comparePassword` (line 50). Generates fresh access + refresh tokens (lines 56–61). Saves new refresh token to DB (line 63). Sets both as httpOnly, SameSite=lax cookies (lines 76–91). Uses timing-safe comparison indirectly via bcrypt.

### ✅ Logout — `app/api/auth/logout/route.ts`
Calls `deleteRefreshToken(rawToken)` (line 5–7) to invalidate the DB record. Zeroes out both cookies (lines 9–22). No auth guard — deliberately public so a client with an expired access token can still log out.

### ⚠️ Refresh-token — `app/api/auth/refresh/route.ts` — **No rotation**
Verifies the JWT (`verifyRefreshToken` line 14) and then cross-checks against the DB (`validateRefreshToken` line 19). Issues a new `access_token` cookie (lines 36–43). **Does NOT call `deleteRefreshToken` or `saveRefreshToken`.** The original refresh token is not invalidated or replaced. If it is stolen, it remains usable until its 7-day expiry. True rotation (delete old, issue new) is missing.

Evidence: `lib/auth/session.ts` exports `deleteRefreshToken` (line 23) and `saveRefreshToken` (line 5) — both are unused in the refresh route.

### ✅ Email verification — `app/api/auth/verify-email/route.ts`
`GET ?token=…` looks up user by `verifyToken` (line 11), checks expiry (line 15), sets `emailVerified: true`, nulls both token fields (line 19). Token is 32 random bytes generated at register (`crypto.randomBytes(32)` in `register/route.ts` line 78).

### ✅ Password reset
`POST /api/auth/forgot-password/route.ts` — rate-limited via `password-reset` limiter (3 attempts/15 min, line 13). Returns the same response whether the email exists or not (line 27 — non-enumerable). Generates 32-byte token, sets 1h expiry (line 34). Sends email via `sendPasswordResetEmail`.

`POST /api/auth/reset-password/route.ts` — validates token and expiry (lines 17–29), hashes new password (line 31), nulls token fields, calls `deleteAllUserTokens(user.id)` (line 36) to invalidate all active sessions after a reset.

---

## 2. Data Layer

### Prisma Models — Coverage

| Model | API Coverage | DB Functions | Notes |
|---|---|---|---|
| `Workspace` | `GET/PATCH /api/workspace`, `PATCH /api/workspace/plan` | `lib/db/workspaces.ts` | ✅ |
| `User` | `GET/POST /api/workspace/members`, auth routes | `lib/db/users.ts` | ✅ |
| `Lead` | Full CRUD + import + send + replies + mark-replied/handled + unsubscribe | `lib/db/leads.ts` | ✅ |
| `Campaign` | Full CRUD + status + leads management + dispatch | `lib/db/campaigns.ts` | ✅ |
| `CampaignLead` | Managed via `campaigns/[id]/leads` and `campaigns/[id]/leads/[leadId]` | `lib/db/campaigns.ts:addLeadToCampaign` | ✅ |
| `EmailLog` | `GET/POST /api/emails`, `GET /api/emails/[id]`, `PATCH /api/emails/[id]/status` | `lib/db/emails.ts` | ✅ |
| `SenderAccount` | Full CRUD + warmup + verify + reset-daily | `lib/db/senderAccounts.ts` | ✅ |
| `EmailTemplate` | Full CRUD via `/api/templates` | `lib/db/templates.ts` | ✅ |
| `FollowUp` | `GET/POST/PATCH/DELETE /api/followups`, `POST /api/followups/[id]/done`, dispatch | `lib/db/followups.ts` | ✅ |
| `FollowUpSequence` | **No management routes** | Used in `lib/email/followup-dispatcher.ts:24` | ❌ See below |
| `ActivityLog` | `GET /api/activity` | `lib/db/activity.ts` | ✅ |
| `WebhookEvent` | Ingested via `POST /api/webhooks`, processed by cron job | `lib/db/webhooks.ts` | ✅ |
| `WebhookLog` | Created/updated in webhook routes and `lib/webhooks/processor.ts` | `lib/db/webhook-logs.ts` | ✅ |
| `RefreshToken` | Created at login/register, validated at refresh, deleted at logout/reset | `lib/auth/session.ts` | ✅ |
| `EmailRetry` | Created/updated by `lib/retry/engine.ts` and `retry-emails` cron job | `lib/db/retries.ts` | ✅ |
| `EmailUsage` | Tracked internally by `lib/email/sendEmail.ts:47–58` (per-provider daily/monthly counts) | Inline in `sendEmail.ts` | ✅ Internal only |
| `EmailSuppression` | Written by `lib/email/suppression.ts:suppressAddress`, read by `sendEmail.ts:114` | `lib/email/suppression.ts` | ✅ |
| `LeadReply` | Created by `app/api/webhooks/inbound/route.ts`, read via `GET /api/leads/[id]/replies` (ADMIN only) | `lib/db/leadReplies.ts` | ✅ |

#### ❌ `FollowUpSequence` — No management API

The model (`prisma/schema.prisma:259–272`) and its DB relations are complete. `lib/email/followup-dispatcher.ts:24` includes `sequence: true` and uses `sequence.subject` / `sequence.body` when present. Sequences cannot be created, updated, or deleted through any API route. They can only be created via `prisma/seed.ts` or direct DB access. Campaigns have a `followUpDays` field but no route to define step-by-step sequences.

---

## 3. API Routes

All 55 routes enumerated. Auth column = `withAuth` wrapper applied. Zod column = input validated with Zod schema. Scope = workspaceId enforced on data access.

### Auth routes (all public by design)

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `POST /api/auth/register` | — | ❌ manual | N/A | Validates with if/else, not Zod |
| `POST /api/auth/login` | — | ❌ manual | N/A | Validates with if/else |
| `POST /api/auth/logout` | — | — | N/A | No body |
| `POST /api/auth/refresh` | — | — | N/A | No body beyond cookie |
| `GET /api/auth/me` | ✅ | — | User only | |
| `POST /api/auth/forgot-password` | — | ❌ manual | N/A | |
| `POST /api/auth/reset-password` | — | ❌ manual | N/A | |
| `GET /api/auth/verify-email` | — | — | N/A | Token in query param |

### Leads

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/leads` | ✅ | ❌ query only | ✅ workspaceId | Pagination params parsed manually |
| `POST /api/leads` | ✅ | ✅ `createLeadSchema` | ✅ | |
| `GET /api/leads/[id]` | ✅ | — | ✅ | |
| `PATCH /api/leads/[id]` | ✅ | ✅ `updateLeadSchema` | ✅ | |
| `DELETE /api/leads/[id]` | ✅ | — | ✅ | |
| `POST /api/leads/import` | ✅ | ✅ `createLeadSchema` per row | ✅ | Max 500 rows |
| `POST /api/leads/[id]/send` | ✅ | ✅ inline `bodySchema` | ✅ | Role check: USER can only send to own leads |
| `POST /api/leads/[id]/unsubscribe` | ✅ | — | ✅ | |
| `POST /api/leads/[id]/mark-replied` | ✅ | — | ✅ | Role-scoped |
| `POST /api/leads/[id]/mark-handled` | ✅ | — | ✅ | Role-scoped |
| `GET /api/leads/replies` | ✅ | — | ✅ | ADMIN sees workspace; USER sees own |
| `GET /api/leads/replies/count` | ✅ | — | ✅ | |
| `GET /api/leads/[id]/replies` | ✅ | — | ✅ | **ADMIN only** — stored reply bodies |

### Campaigns

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/campaigns` | ✅ | — | ✅ | |
| `POST /api/campaigns` | ✅ | ✅ `createCampaignSchema` | ✅ | |
| `GET /api/campaigns/[id]` | ✅ | — | ✅ | |
| `PATCH /api/campaigns/[id]` | ✅ | ✅ `updateCampaignSchema` | ✅ | |
| `DELETE /api/campaigns/[id]` | ✅ | — | ✅ | |
| `POST /api/campaigns/[id]/leads` | ✅ | ✅ inline `addLeadSchema` | ✅ | |
| `DELETE /api/campaigns/[id]/leads/[leadId]` | ✅ | — | ✅ | |
| `PATCH /api/campaigns/[id]/status` | ✅ | ✅ `campaignStatusSchema` | ✅ | |
| `POST /api/campaigns/[id]/send` | ✅ | — | ✅ | Rate-limited via `email-send` limiter |

### Email Logs

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/emails` | ✅ | — | ✅ | |
| `POST /api/emails` | ✅ | ✅ `createEmailLogSchema` | ✅ | 422 if lead unsubscribed |
| `GET /api/emails/[id]` | ✅ | — | ✅ | Scoped via `sentBy.workspaceId` join |
| `PATCH /api/emails/[id]/status` | ✅ | ✅ inline `statusSchema` | ✅ | |

### Follow-ups

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/followups` | ✅ | — | ✅ | |
| `POST /api/followups` | ✅ | ✅ `createFollowUpSchema` | ✅ | |
| `PATCH /api/followups/[id]` | ✅ | ✅ `updateFollowUpSchema` | ✅ | |
| `DELETE /api/followups/[id]` | ✅ | — | ✅ | |
| `POST /api/followups/[id]/done` | ✅ | — | ✅ | |
| `POST /api/followups/dispatch` | ✅ | — | ✅ | **ADMIN only** |

### Templates

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/templates` | ✅ | — | ✅ | |
| `POST /api/templates` | ✅ | ✅ `createTemplateSchema` | ✅ | |
| `GET /api/templates/[id]` | ✅ | — | ✅ | |
| `PATCH /api/templates/[id]` | ✅ | ✅ `updateTemplateSchema` | ✅ | |
| `DELETE /api/templates/[id]` | ✅ | — | ✅ | |

### Sender Accounts

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/sender-accounts` | ✅ | — | ✅ | |
| `POST /api/sender-accounts` | ✅ | ✅ `createSenderAccountSchema` | ✅ | |
| `GET /api/sender-accounts/[id]` | ✅ | — | ✅ | |
| `PATCH /api/sender-accounts/[id]` | ✅ | ✅ `updateSenderAccountSchema` | ✅ | |
| `DELETE /api/sender-accounts/[id]` | ✅ | — | ✅ | |
| `PATCH /api/sender-accounts/[id]/warmup` | ✅ | ✅ inline `warmupSchema` | ✅ | |
| `POST /api/sender-accounts/[id]/verify` | ✅ | — | ✅ | ⚠️ Does NOT test-send — see §9 |
| `POST /api/sender-accounts/reset-daily` | ✅ | — | ✅ | **ADMIN only** |

### Metrics / Onboarding / Activity

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/metrics` | ✅ | — | ✅ | ADMIN vs USER branching |
| `GET /api/onboarding` | ✅ | — | ✅ | |
| `GET /api/activity` | ✅ | — | ✅ | |

### Webhooks

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `POST /api/webhooks` | — | — | — | Rate-limited; no signature verification |
| `POST /api/webhooks/email` | — | — | — | Signature verified per provider (see §6) |
| `POST /api/webhooks/inbound` | — | — | — | Resend HMAC signature verified |
| `GET /api/webhooks/unprocessed` | ✅ | — | N/A | **ADMIN only** |
| `POST /api/webhooks/[id]/processed` | ✅ | — | N/A | **ADMIN only** |

### Workspace / Admin / Jobs / Retries / Unsubscribe

| Route | Auth | Zod | Scope | Notes |
|---|---|---|---|---|
| `GET /api/workspace` | ✅ | — | ✅ | |
| `PATCH /api/workspace` | ✅ | ✅ `updateWorkspaceSchema` | ✅ | |
| `GET /api/workspace/members` | ✅ | — | ✅ | **ADMIN only** |
| `POST /api/workspace/members` | ✅ | ✅ inline `addMemberSchema` | ✅ | **ADMIN only** |
| `PATCH /api/workspace/plan` | ✅ | ✅ `updatePlanSchema` | ✅ | **ADMIN only** |
| `GET /api/admin/security` | ✅ | — | N/A | **ADMIN only** — ⚠️ lies: reports `csrf.enabled: true` |
| `POST /api/jobs/run` | ✅ | ✅ inline `jobSchema` | N/A | **ADMIN only** — manual job trigger |
| `GET /api/jobs/status` | ✅ | — | N/A | **ADMIN only** — ⚠️ missing `retry-emails` from schedule list |
| `GET /api/retries` | ✅ | — | N/A | **ADMIN only** |
| `POST /api/retries/run` | ✅ | — | N/A | **ADMIN only** |
| `GET /api/unsubscribe` | — | — | — | Token from email link; public |

---

## 4. Email Send Chain

### Complete trace: `sender.ts` → `sendEmail.ts` → providers

```
POST /api/leads/[id]/send  or  campaign dispatcher
        │
        ▼
lib/email/sender.ts: sendEmail()
  1. getSenderAccountById() — verifies active, within dailyLimit
  2. prisma.lead.findUnique() — verifies lead exists, not unsubscribed
  3. prisma.workspace.findUnique({ select: emailProvider }) — resolves provider preference
  4. buildLeadVariables(lead) → merges with caller variables
  5. renderTemplate(subject, vars) + renderTemplate(body, vars) — Handlebars compilation
     via lib/email/renderer.ts
  6. crypto.randomBytes(32) → unsubscribeToken, appends unsubscribe URL to body
  7. resolves INBOUND_EMAIL_ADDRESS → sets Reply-To header
  8. calls sendEmail() from sendEmail.ts ──────────────────────────────────────┐
  9a. success → prisma.emailLog.create({ status: 'SENT', unsubscribeToken })   │
               + prisma.senderAccount.update({ dailySent: { increment: 1 } }) │
  9b. failure → prisma.emailLog.create({ status: 'FAILED' })                  │
        │                                                                       │
        ▼                                                                       │
lib/email/sendEmail.ts: sendEmail()  ◄──────────────────────────────────────────┘
  1. validateEmail(to) — regex + DNS MX check (10-min cache)
  2. prisma.emailSuppression.findUnique() — suppression check
  3. capacity check: brevoHasCapacity() / resendHasCapacity()
     (prisma.emailUsage.findUnique per provider per period)
  4. tryProvider(primary, opts) → sendViaBrevo() or sendViaResend()
  5. on failure: tryProvider(fallback, opts) if in 'auto' mode
  6. on success: incrementUsage(provider) — prisma.emailUsage.upsert()
        │
        ▼
lib/email/providers/brevo.ts: sendViaBrevo()
  fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST' })

lib/email/providers/resend.ts: sendViaResend()
  new Resend(key).emails.send(...)
```

**All five steps confirmed:**
- ✅ Provider selection + fallback: `sendEmail.ts:132–158`
- ✅ Suppression check: `sendEmail.ts:112–127`
- ✅ Usage tracking: `sendEmail.ts:47–58` (`EmailUsage` upsert)
- ✅ EmailLog creation: `sender.ts:90–101` (SENT) and `sender.ts:104–111` (FAILED)
- ✅ Unsubscribe token embedded in every outbound email: `sender.ts:53–56`

**One gap:** `POST /api/emails` (manual log route) calls `createEmailLog` from `lib/db/emails.ts:51`, which also calls `incrementDailySent(senderAccountId)` (line 59). This path bypasses `sender.ts` entirely — template rendering, suppression checks, and DNS validation are skipped. It's a raw logging endpoint, not a send endpoint.

---

## 5. Background Jobs

### ✅ Scheduler start chain
`next.config.js:6` — `experimental.instrumentationHook: true`
→ `instrumentation.ts:2` — `import('./lib/jobs/init').then(m => m.initializeJobs())`
→ `lib/jobs/init.ts:6` — `startScheduler()`
→ `lib/jobs/scheduler.ts:16` — registers all 6 cron jobs

### All 6 jobs

| Job | Schedule | Implementation | Status |
|---|---|---|---|
| `send-campaigns` | `*/5 * * * *` | `lib/jobs/send-campaigns.ts` — `prisma.campaign.findMany({ status: 'ACTIVE' })` → `dispatchCampaign` | ✅ |
| `send-followups` | `*/10 * * * *` | `lib/jobs/send-followups.ts` — all workspaces → `dispatchDueFollowUps` | ✅ |
| `process-webhooks` | `*/2 * * * *` | `lib/jobs/process-webhooks.ts` — `prisma.webhookEvent.findMany({ processed: false })` → marks email status | ✅ |
| `warmup-checker` | `0 * * * *` | `lib/jobs/warmup-checker.ts` — promotes WARMING→WARM (≥80% utilization + ≥50 limit), demotes WARM→WARMING (0 sent) | ✅ |
| `reset-daily-limits` | `0 0 * * *` | `lib/jobs/reset-daily-limits.ts` — `prisma.senderAccount.updateMany({ data: { dailySent: 0 } })` | ✅ |
| `retry-emails` | `*/15 * * * *` | `lib/jobs/retry-emails.ts` → `lib/retry/engine.ts` — schedules from FAILED logs, executes via `lib/email/sender.ts` | ✅ |

All jobs use `lib/jobs/runner.ts` for lifecycle logging (start, duration, error capture).

**⚠️ Minor gap:** `GET /api/jobs/status/route.ts:24–30` hardcodes a `JOB_SCHEDULE` array with only 5 entries — `retry-emails` is missing. The actual scheduler (`scheduler.ts`) correctly registers all 6. This is a documentation bug in the admin UI endpoint, not a functional bug.

**⚠️ Serverless warning:** `node-cron` runs cron jobs inside the Node.js process. On serverless runtimes (Vercel, AWS Lambda) where processes are ephemeral, the scheduler in `instrumentation.ts` may never persist long enough to fire. The `POST /api/jobs/run` manual trigger provides a workaround.

---

## 6. Webhooks

### Resend — ✅ Fully verified

`lib/webhooks/verifyResend.ts` — HMAC-SHA256 of `{svix-id}.{svix-timestamp}.{rawBody}` with timing-safe compare (`crypto.timingSafeEqual` line 57). Rejects timestamps older than 5 minutes (line 41). Accepts multiple `v1,<base64>` values from the `svix-signature` header (line 56).

**Without `RESEND_WEBHOOK_SECRET` in production:** lines 22–31 — explicitly rejects (`return false`) with an error log. Safe.

**Without `RESEND_WEBHOOK_SECRET` in development:** accepts without verification (line 32–33). Intentional dev bypass.

Used at:
- `app/api/webhooks/email/route.ts:89` (bounce/complaint)
- `app/api/webhooks/inbound/route.ts:137` (reply detection)

### Brevo — ❌ Fails open when secret is unset

`app/api/webhooks/email/route.ts:8–14`:
```ts
function verifyBrevoSignature(request: NextRequest): boolean {
  const secret = process.env.BREVO_WEBHOOK_SECRET
  if (!secret) return true   // ← accepts everything if env var is missing
  ...
}
```

If `BREVO_WEBHOOK_SECRET` is not set, this function returns `true` immediately. The route handler at line 95 logs a warning but still calls `verifyBrevoSignature` and accepts the request when it returns true. **Any unauthenticated POST to `/api/webhooks/email?provider=brevo` will be processed as legitimate in all environments when the secret is absent.**

The Resend handler (same file, line 89) correctly rejects in production when its secret is absent.

### Generic webhook — `POST /api/webhooks`
Rate-limited (60 req/min via `webhook` limiter). No signature verification. Creates both a `WebhookEvent` and a `WebhookLog`, then applies the event immediately. This endpoint is documented as public but is not meant for direct external access — it has no replay protection beyond rate limiting.

### Inbound (reply detection) — ✅
`app/api/webhooks/inbound/route.ts` — Resend HMAC verification (line 137), idempotency check via `WebhookLog.emailId` (lines 153–163), stores plain-text reply body via `createLeadReplyIdempotent` (idempotent upsert on `providerMessageId`), calls `markLeadReplied` (stage-aware, never downgrades stage).

---

## 7. Security

### ❌ CSRF — Dead code

`lib/security/csrf.ts` — fully implemented: `generateCsrfToken`, `setCsrfCookie`, `validateCsrfToken` (timing-safe compare via `crypto.timingSafeEqual`), and `withCsrf` higher-order wrapper.

**Grep result for `withCsrf|validateCsrfToken|setCsrfCookie|generateCsrfToken` across all source files:** zero matches outside `lib/security/csrf.ts` itself and the barrel re-export in `lib/security/index.ts`. No route handler wraps itself with `withCsrf`.

**Additional finding:** `app/api/admin/security/route.ts:28` returns a hardcoded JSON object with `csrf: { enabled: true, ... }`. This is incorrect — CSRF is not enabled on any route. This response misleads anyone using the admin security endpoint to audit the system.

**Impact assessment:** All state-mutating routes use httpOnly cookies with `SameSite: lax`. `lax` prevents cross-site POSTs from other origins from carrying the cookie in most browsers, which provides partial CSRF mitigation. However it is not equivalent to verified double-submit CSRF tokens, and `lax` does not protect against top-level navigation-based attacks or same-site subdomain attacks.

### ❌ Encryption — Dead code

`lib/security/encryption.ts` — AES-256-GCM `encrypt(text)`/`decrypt(encryptedData)` fully implemented. `ENCRYPTION_KEY` (64-char hex, 32 bytes) is configured in `.env`.

**Grep result for any import of `lib/security/encryption` or `from.*encryption`:** zero matches in source files (excluding node_modules). `lib/security/index.ts` does NOT re-export it (only re-exports `rate-limiter`, `headers`, `sanitiser`, `csrf`).

**Consequence:** `app/privacy/page.tsx:75` states "AES-256-GCM encryption for sensitive credentials at rest" but this is not implemented. No field in the Prisma schema is encrypted.

### ✅ Rate limiting — Implemented but in-memory only

`lib/security/rate-limiter.ts` — five `RateLimiterMemory` instances (`auth`, `api`, `email-send`, `webhook`, `password-reset`). Used in:
- Login (line 22 of login route), Register (line 13), Forgot-password (line 13) — by IP
- All API routes via `withAuth` (line 41 of `middleware/auth.ts`) — by userId
- Email send (line 7 of campaigns send route) — by userId
- Webhook ingest (line 9 of webhooks route) — by IP

**Critical caveat:** `RateLimiterMemory` is not shared across processes. On any serverless or multi-worker deployment, each worker has its own counter. Rate limits are only effective in single-process deployments.

### ✅ Security headers — Applied to all auth and API routes

`lib/security/headers.ts` — CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`. HSTS added in production. Applied via `applySecurityHeaders(response)` called from every auth route and the `withAuth` wrapper.

### ✅ Input sanitisation

`lib/security/sanitiser.ts` — `sanitiseString` (strips control chars), `stripHtml` (regex tag removal), `sanitiseUrl` (protocol whitelist). All Zod schemas in `lib/api/validation.ts` pipe string fields through `sanitiseString` and `stripHtml` via the `sanitisedString` / `sanitisedText` helper functions (lines 12–22).

---

## 8. Config Gaps

### Required — app will crash without these

| Variable | Used at | Missing behavior |
|---|---|---|
| `DATABASE_URL` | Prisma client on startup | PrismaClientInitializationError at first DB call |
| `DIRECT_URL` | `prisma migrate` only | Migrations fail; runtime unaffected |
| `JWT_ACCESS_SECRET` | `lib/auth/jwt.ts:13` with `!` assertion | `undefined` → `jsonwebtoken` signs with `undefined` → tokens invalid on verification in middleware |
| `JWT_REFRESH_SECRET` | `lib/auth/jwt.ts:14` with `!` assertion | Same as above for refresh tokens |
| `RESEND_API_KEY` | `lib/email/transactional.ts:getResend()` | Throws `Error: RESEND_API_KEY is not configured` on any register/forgot-password call |

**Note on `JWT_ACCESS_SECRET`:** `middleware.ts:5` falls back to `'fallback-dev-secret'` if undefined. `lib/auth/jwt.ts:13` does not — it uses the `!` non-null assertion. In practice: middleware will use the fallback but `generateAccessToken` will sign with `undefined` (which `jsonwebtoken` coerces to the string `"undefined"`), causing all tokens to be invalid against the middleware. App is effectively broken without this var.

### Required for outreach email functionality

| Variable | Used at | Missing behavior |
|---|---|---|
| `BREVO_API_KEY` | `lib/email/providers/brevo.ts:getApiKey()` | Throws if Brevo is selected as primary provider |
| `RESEND_API_KEY` | `lib/email/providers/resend.ts:getResend()` | Throws if Resend is selected; also blocks transactional emails |

At least one of `BREVO_API_KEY` or `RESEND_API_KEY` must be set. `sendEmail.ts:154` returns `{ success: false, error: 'All providers exhausted' }` if neither has capacity, so sends fail gracefully (no crash), but no emails are sent.

### Required for deliverability features

| Variable | Used at | Missing behavior |
|---|---|---|
| `INBOUND_EMAIL_ADDRESS` | `lib/email/sender.ts:65` | Reply-To header omitted; automatic reply detection via inbound webhook won't work |
| `RESEND_WEBHOOK_SECRET` | `lib/webhooks/verifyResend.ts:22–30` | Inbound webhook **rejects** in production; bounce/complaint webhook rejects in production |
| `BREVO_WEBHOOK_SECRET` | `app/api/webhooks/email/route.ts:9` | **Fails open** — accepts all unsigned requests |
| `RESEND_INBOUND_WEBHOOK_SECRET` | `app/api/webhooks/inbound/route.ts:136` | Falls back to `RESEND_WEBHOOK_SECRET`; optional |

### Optional with defaults

| Variable | Default | Used for |
|---|---|---|
| `RESEND_FROM_EMAIL` | `onboarding@resend.dev` | `lib/email/transactional.ts:3` — From address for auth emails |
| `BREVO_DAILY_LIMIT` | `300` | `lib/email/sendEmail.ts:63` |
| `RESEND_MONTHLY_LIMIT` | `3000` | `lib/email/sendEmail.ts:68` |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` | Email links, unsubscribe redirects |

### Present in `.env` but apparently unused by the real backend

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` — Supabase credentials from the removed prototype. No file in `app/`, `lib/`, or `middleware.ts` imports `@supabase/ssr` or `@supabase/supabase-js`. These variables are inert but their presence alongside `ENCRYPTION_KEY` (also unused) makes `.env` misleading.

---

## 9. Dead / Orphaned Code

| File | Reason dead | Notes |
|---|---|---|
| `auth.ts` (root) | Never imported | Early JWT draft; superseded by `lib/auth/` |
| `db.ts` (root) | Never imported | Early Prisma singleton; superseded by `lib/db/client.ts` |
| `route.ts` (root) | Not in `app/api/`; never imported | Early auth route handler; broken imports |
| `seed.ts` (root) | Never imported; duplicate of `prisma/seed.ts` | |
| `page.tsx` (root) | Not in `app/`; 33 KB marketing page fragment | |
| `layout.tsx` (root) | Not in `app/` | |
| `globals.css` (root) | Not in `app/` | |
| `dashboard.module.css`, `login.module.css`, `overview.module.css`, `sender.module.css` (root) | CSS modules from early prototype, not imported | |
| `lib/security/csrf.ts` | Zero imports outside itself | Fully implemented but never applied to any route |
| `lib/security/encryption.ts` | Zero imports anywhere; `lib/security/index.ts` does not re-export it | Fully implemented; ENCRYPTION_KEY configured; never called |
| `lib/email/renderTemplate.ts` | Thin wrapper over `lib/email/renderer.ts`; not imported by any route handler | `lib/email/sender.ts` imports directly from `renderer.ts` |
| `screenshot-dashboard.js` | Development Playwright script; not imported | |
| `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_*` in `.env` | No backend code imports Supabase SDK | Leftover from removed prototype |
| `ENCRYPTION_KEY` in `.env` | `encryption.ts` is dead code | |

**⚠️ False security report:** `app/api/admin/security/route.ts:28` hardcodes `csrf: { enabled: true }` in its response. This is factually wrong and misleads any admin or auditor who calls this endpoint. CSRF is not enabled on any route.

**⚠️ `sender-accounts/verify` misleads:** `POST /api/sender-accounts/[id]/verify/route.ts` checks whether `BREVO_API_KEY` or `RESEND_API_KEY` env vars are set. It does not test-send an email. The route name implies deliverability verification but provides only configuration presence checks.

---

## 10. Remaining Work — Prioritised

Ordered by what blocks core functionality first.

| # | Priority | Area | Issue | Files |
|---|---|---|---|---|
| 1 | 🔴 Critical | Auth | Refresh tokens not rotated. A stolen refresh token is valid for 7 days with no way to invalidate it. | `app/api/auth/refresh/route.ts` — add `deleteRefreshToken(rawToken)` before issuing a new token, and optionally `saveRefreshToken` for the new one |
| 2 | 🔴 Critical | Webhooks | Brevo webhook fails open: `BREVO_WEBHOOK_SECRET` missing → accepts all unsigned requests in production | `app/api/webhooks/email/route.ts:9` — change `if (!secret) return true` to match Resend's behaviour (reject in prod) |
| 3 | 🟠 High | Security | `lib/security/csrf.ts` is implemented but wired to nothing; `admin/security` incorrectly reports `csrf.enabled: true` | Either remove the module or apply `withCsrf` to non-auth mutation routes; fix the hardcoded snapshot in `admin/security/route.ts:28` |
| 4 | 🟠 High | Data layer | `FollowUpSequence` has no management API. Campaigns with multi-step sequences can only be configured via seed or direct DB. | Add `GET/POST /api/campaigns/[id]/sequences` and `PATCH/DELETE /api/campaigns/[id]/sequences/[stepId]` |
| 5 | 🟠 High | Security | `lib/security/encryption.ts` is dead. Privacy page promises at-rest encryption (`app/privacy/page.tsx:75`). | Encrypt sensitive fields (e.g., `SenderAccount` API keys if stored) or remove the privacy statement and the `ENCRYPTION_KEY` from `.env` |
| 6 | 🟡 Medium | Config | `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` missing → silent broken auth (middleware uses fallback, jwt.ts uses `!` assertion). | Add startup validation that throws clearly if these are absent |
| 7 | 🟡 Medium | Jobs | `RateLimiterMemory` is per-process. On serverless/multi-worker deployments, rate limits are bypassed. | Replace with `RateLimiterRedis` or `RateLimiterPostgres` for any production deployment with >1 worker |
| 8 | 🟡 Medium | Jobs | `node-cron` doesn't survive serverless cold-starts. `POST /api/jobs/run` is the only reliable trigger. | Document clearly or replace with an external scheduler (Vercel Cron, pg_cron, Upstash) |
| 9 | 🟡 Medium | Auth | Zod validation missing on auth routes (register, login, forgot-password, reset-password). Currently manual if/else. | Apply Zod schemas for consistency and to catch edge cases (empty strings, type coercions) |
| 10 | 🟡 Medium | Routes | `sender-accounts/verify` does not test-send. Name implies deliverability check. | Either implement a test send or rename to `check-config` |
| 11 | 🟡 Medium | Admin | `GET /api/jobs/status` `JOB_SCHEDULE` array is missing `retry-emails`. | Add `{ name: 'retry-emails', schedule: '*/15 * * * *' }` to the array in `app/api/jobs/status/route.ts:24` |
| 12 | 🟢 Low | Cleanup | Root-level dead files: `auth.ts`, `db.ts`, `route.ts`, `seed.ts`, `page.tsx`, `layout.tsx`, `globals.css`, four `.module.css` files | Delete |
| 13 | 🟢 Low | Cleanup | `lib/email/renderTemplate.ts` is an unused thin wrapper over `renderer.ts` | Delete or consolidate |
| 14 | 🟢 Low | Config | `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_*` in `.env` are leftover from the removed prototype | Remove from `.env` and `.env.example` |
