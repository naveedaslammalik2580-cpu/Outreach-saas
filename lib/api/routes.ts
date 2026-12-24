/**
 * API Route Reference
 *
 * All routes require Authorization: Bearer <access_token> header
 * (or access_token httpOnly cookie) unless marked PUBLIC.
 *
 * Auth
 *   POST   /api/auth/register          PUBLIC — create workspace + admin user
 *   POST   /api/auth/login             PUBLIC — returns access + refresh tokens
 *   POST   /api/auth/refresh           PUBLIC — exchange refresh token for new access token
 *   GET    /api/auth/me                — current user profile
 *   POST   /api/auth/logout            — revoke refresh token
 *
 * Leads
 *   GET    /api/leads                  — list workspace leads (?q=search)
 *   POST   /api/leads                  — create lead
 *   GET    /api/leads/:id              — get lead
 *   PATCH  /api/leads/:id              — update lead
 *   DELETE /api/leads/:id              — delete lead
 *   POST   /api/leads/:id/unsubscribe  — unsubscribe lead
 *
 * Email Logs
 *   GET    /api/emails                 — list workspace emails (?limit=100)
 *   POST   /api/emails                 — 410, direct log creation removed (#50)
 *   GET    /api/emails/:id             — get email log
 *   PATCH  /api/emails/:id/status      — update email status { status: EmailStatus }
 *
 * Follow-ups
 *   GET    /api/followups              — list pending follow-ups for current user
 *   POST   /api/followups              — create follow-up
 *   PATCH  /api/followups/:id          — update follow-up
 *   DELETE /api/followups/:id          — delete follow-up
 *   POST   /api/followups/:id/done     — mark follow-up complete
 *
 * Templates
 *   GET    /api/templates              — list workspace templates
 *   POST   /api/templates              — create template
 *   GET    /api/templates/:id          — get template
 *   PATCH  /api/templates/:id          — update template
 *   DELETE /api/templates/:id          — delete template
 *
 * Sender Accounts
 *   GET    /api/sender-accounts        — list workspace sender accounts
 *   POST   /api/sender-accounts        — create sender account
 *   GET    /api/sender-accounts/:id    — get sender account
 *   PATCH  /api/sender-accounts/:id    — update sender account
 *   DELETE /api/sender-accounts/:id    — delete sender account
 *   PATCH  /api/sender-accounts/:id/warmup — update warmup status { status: WarmupStatus }
 *
 * Metrics
 *   GET    /api/metrics                — user metrics (admin gets workspace-wide metrics)
 *
 * Activity
 *   GET    /api/activity               — activity log (?limit=50; admin sees workspace-wide)
 *
 * Workspace
 *   GET    /api/workspace              — get workspace + users
 *   PATCH  /api/workspace              — update workspace name
 *   PATCH  /api/workspace/plan         ADMIN — update workspace plan
 */

export const API_ROUTES = {
  auth: {
    register: '/api/auth/register',
    login: '/api/auth/login',
    refresh: '/api/auth/refresh',
    me: '/api/auth/me',
    logout: '/api/auth/logout',
    forgotPassword: '/api/auth/forgot-password',
    resetPassword: '/api/auth/reset-password',
    verifyEmail: '/api/auth/verify-email',
  },
  leads: {
    list: '/api/leads',
    create: '/api/leads',
    import: '/api/leads/import',
    get: (id: string) => `/api/leads/${id}`,
    update: (id: string) => `/api/leads/${id}`,
    delete: (id: string) => `/api/leads/${id}`,
    unsubscribe: (id: string) => `/api/leads/${id}/unsubscribe`,
  },
  emails: {
    list: '/api/emails',
    create: '/api/emails',
    get: (id: string) => `/api/emails/${id}`,
    status: (id: string) => `/api/emails/${id}/status`,
  },
  followups: {
    list: '/api/followups',
    create: '/api/followups',
    update: (id: string) => `/api/followups/${id}`,
    delete: (id: string) => `/api/followups/${id}`,
    done: (id: string) => `/api/followups/${id}/done`,
  },
  templates: {
    list: '/api/templates',
    create: '/api/templates',
    get: (id: string) => `/api/templates/${id}`,
    update: (id: string) => `/api/templates/${id}`,
    delete: (id: string) => `/api/templates/${id}`,
  },
  senderAccounts: {
    list: '/api/sender-accounts',
    create: '/api/sender-accounts',
    get: (id: string) => `/api/sender-accounts/${id}`,
    update: (id: string) => `/api/sender-accounts/${id}`,
    delete: (id: string) => `/api/sender-accounts/${id}`,
    warmup: (id: string) => `/api/sender-accounts/${id}/warmup`,
    verify: (id: string) => `/api/sender-accounts/${id}/verify`,
    gmailConnect: (id: string) => `/api/mailbox/gmail/connect?senderAccountId=${encodeURIComponent(id)}`,
    gmailDisconnect: '/api/mailbox/gmail/disconnect',
    gmailTest: '/api/mailbox/gmail/test',
    resetDaily: '/api/sender-accounts/reset-daily',
  },
  metrics: '/api/metrics',
  activity: '/api/activity',
  workspace: {
    get: '/api/workspace',
    update: '/api/workspace',
    plan: '/api/workspace/plan',
    members: '/api/workspace/members',
    invites: '/api/workspace/invites',
  },
  jobs: {
    run: '/api/jobs/run',
    status: '/api/jobs/status',
  },
  retries: {
    list: '/api/retries',
    run: '/api/retries/run',
  },
  unsubscribe: '/api/unsubscribe',
  admin: {
    security: '/api/admin/security',
  },
} as const
