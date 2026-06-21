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
 * Campaigns
 *   GET    /api/campaigns              — list workspace campaigns
 *   POST   /api/campaigns              — create campaign
 *   GET    /api/campaigns/:id          — get campaign
 *   PATCH  /api/campaigns/:id          — update campaign
 *   DELETE /api/campaigns/:id          — delete campaign
 *   POST   /api/campaigns/:id/leads    — add lead to campaign { leadId }
 *   DELETE /api/campaigns/:id/leads/:leadId — remove lead from campaign
 *   PATCH  /api/campaigns/:id/status   — update status { status: CampaignStatus }
 *
 * Email Logs
 *   GET    /api/emails                 — list workspace emails (?limit=100)
 *   POST   /api/emails                 — log sent email (422 if lead unsubscribed)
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
 * Webhooks
 *   POST   /api/webhooks               PUBLIC — ingest provider webhook events
 *   GET    /api/webhooks/unprocessed   ADMIN — list unprocessed events
 *   POST   /api/webhooks/:id/processed ADMIN — mark event processed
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
  campaigns: {
    list: '/api/campaigns',
    create: '/api/campaigns',
    get: (id: string) => `/api/campaigns/${id}`,
    update: (id: string) => `/api/campaigns/${id}`,
    delete: (id: string) => `/api/campaigns/${id}`,
    addLead: (id: string) => `/api/campaigns/${id}/leads`,
    removeLead: (id: string, leadId: string) => `/api/campaigns/${id}/leads/${leadId}`,
    status: (id: string) => `/api/campaigns/${id}/status`,
    send: (id: string) => `/api/campaigns/${id}/send`,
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
    dispatch: '/api/followups/dispatch',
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
    resetDaily: '/api/sender-accounts/reset-daily',
  },
  onboarding: '/api/onboarding',
  metrics: '/api/metrics',
  activity: '/api/activity',
  webhooks: {
    ingest: '/api/webhooks',
    unprocessed: '/api/webhooks/unprocessed',
    markProcessed: (id: string) => `/api/webhooks/${id}/processed`,
  },
  workspace: {
    get: '/api/workspace',
    update: '/api/workspace',
    plan: '/api/workspace/plan',
    members: '/api/workspace/members',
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
