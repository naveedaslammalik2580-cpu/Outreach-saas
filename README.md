# Outreach Dashboard

A professional email outreach management platform built with Next.js 14, PostgreSQL (Supabase), and dual email providers (Brevo + Resend).

## Features

- **Multi-tenant workspaces** — each organisation gets its own isolated workspace with role-based access (Admin / User)
- **Campaign management** — create, pause, and complete drip campaigns with status tracking (Draft → Active → Paused → Completed)
- **Lead management** — import and manage leads through a full sales pipeline (New → Contacted → Replied → Meeting → Closed)
- **Email templates** — Handlebars-powered templates with variable substitution
- **Follow-up sequences** — automated timed follow-ups per campaign lead
- **Reply detection** — inbound webhook via Resend marks leads as REPLIED automatically
- **Sender accounts** — manage multiple sending identities with warm-up status tracking
- **Dual email providers** — Brevo as primary (free tier: 300/day), Resend as fallback with configurable daily/monthly caps
- **Bounce & complaint handling** — webhook processors for both providers update email status in real time
- **Analytics dashboard** — sent, opened, replied, bounced metrics with per-campaign breakdowns
- **Activity logs** — full audit trail per workspace
- **Admin panel** — cross-workspace user and email visibility with per-user filtering
- **Auth** — JWT access + refresh tokens, email verification, forgot-password flow
- **Rate limiting** — flexible per-IP and per-user request throttling
- **Error monitoring** — Sentry integration (optional)

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router) |
| Language | TypeScript |
| Database | PostgreSQL via Supabase |
| ORM | Prisma 5 |
| Styling | Tailwind CSS |
| Auth | JWT (jose / jsonwebtoken) + bcryptjs |
| Email — primary | Brevo (Sendinblue) |
| Email — fallback | Resend |
| Templating | Handlebars |
| Scheduling | node-cron |
| Validation | Zod |
| Error tracking | Sentry |

## Getting Started

### Prerequisites

- Node.js ≥ 20
- A Supabase project (PostgreSQL)
- A [Brevo](https://www.brevo.com/) account (free tier is sufficient to start)
- A [Resend](https://resend.com/) account (for transactional auth emails and as outreach fallback)

### 1. Clone & install

```bash
git clone <repo-url>
cd outreach-dashboard
npm install
```

### 2. Configure environment variables

Copy `.env` and fill in every value:

```bash
cp .env .env.local
```

| Variable | Description |
|---|---|
| `DATABASE_URL` | Supabase transaction-mode connection string (port 6543, pgbouncer) |
| `DIRECT_URL` | Supabase session-mode connection string (port 5432, for migrations) |
| `JWT_ACCESS_SECRET` | 64-byte hex secret for access tokens |
| `JWT_REFRESH_SECRET` | 64-byte hex secret for refresh tokens |
| `ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM encryption |
| `RESEND_API_KEY` | Resend API key |
| `RESEND_FROM_EMAIL` | Verified sender address for transactional emails |
| `BREVO_API_KEY` | Brevo API key |
| `BREVO_DAILY_LIMIT` | Max Brevo sends per day before switching to Resend (default: 300) |
| `RESEND_MONTHLY_LIMIT` | Max Resend sends per month (default: 3000) |
| `BREVO_WEBHOOK_SECRET` | Secret for validating Brevo bounce/complaint webhooks |
| `RESEND_WEBHOOK_SECRET` | Secret for validating Resend outbound bounce webhooks |
| `RESEND_INBOUND_WEBHOOK_SECRET` | Secret for validating Resend inbound reply webhooks |
| `INBOUND_EMAIL_ADDRESS` | Reply-To address that Resend routes inbound replies to |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry DSN (leave blank to disable) |
| `NEXT_PUBLIC_APP_URL` | Public URL of the app (e.g. `https://yourdomain.com`) |

Generate secrets:

```bash
# JWT secrets (64 bytes)
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"

# Encryption key (32 bytes)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Run database migrations

```bash
npm run db:migrate
```

### 4. Start the dev server

```bash
npm run dev
```

App runs at [http://localhost:3000](http://localhost:3000).

## Database Commands

```bash
npm run db:migrate   # Run migrations (dev)
npm run db:push      # Push schema without migration history (prototyping)
npm run db:studio    # Open Prisma Studio GUI
```

## Webhook Configuration

Configure the following webhook URLs in your email provider dashboards:

| Provider | Event | URL |
|---|---|---|
| Brevo | Bounces / Spam | `https://yourdomain.com/api/webhooks/email?provider=brevo` |
| Resend | Bounces / Complaints | `https://yourdomain.com/api/webhooks/email?provider=resend` |
| Resend | Inbound replies | `https://yourdomain.com/api/webhooks/inbound` |

## Project Structure

```
app/                 Next.js App Router pages and API routes
├── api/             REST API endpoints (campaigns, leads, emails, auth, webhooks…)
├── campaigns/       Campaign management UI
├── dashboard/       Analytics dashboard
├── emails/          Email log viewer
├── leads/           Lead management UI
├── sender-accounts/ Sender identity management
├── settings/        Workspace and user settings
└── templates/       Email template editor

components/          Shared React components
lib/
├── auth/            JWT helpers, session management
├── client/          Browser-side API utilities
├── config/          App-wide configuration
├── db/              Prisma client singleton
├── email/           Email providers (Brevo, Resend, transactional)
├── jobs/            Cron job definitions (send campaigns, follow-ups, retries)
├── retry/           Auto-retry logic for failed sends
├── security/        Rate limiting, encryption helpers
├── utils/           Shared utilities
└── webhooks/        Webhook signature validation

prisma/
├── schema.prisma    Database schema
└── seed.ts          Database seed script
```

## License

Private — all rights reserved.
