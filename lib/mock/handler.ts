/**
 * Mock request router.
 *
 * Maps (method, path, body) onto the same JSON shapes the real API routes
 * return, so every client module keeps working unchanged. Nothing here touches
 * the network, a database, or an email provider.
 *
 * Two response shapes exist, matching the real server:
 *   - most routes:  { success, data } / { success: false, error }
 *   - /api/auth/*:  bare objects such as { user } / { error }
 */
import type { Lead } from '@/lib/client/leads'
import type { Campaign } from '@/lib/client/campaigns'
import type { Template } from '@/lib/client/templates'
import type { SenderAccount } from '@/lib/client/senderAccounts'
import type { FollowUp } from '@/lib/client/followups'
import type { EmailLog } from '@/lib/client/emails'
import type { WorkspaceMember } from '@/lib/client/workspace'
import type { UserMetrics, AdminMetrics } from '@/lib/db/types'
import { MOCK_SERVER_ERROR_TRIGGER, MOCK_MIN_PASSWORD_LENGTH } from './config'
import { WORKSPACE_ID, type MockUser } from './data'
import {
  getDb,
  getCurrentUser,
  isAdmin,
  signIn,
  signOut,
  nextId,
  nowIso,
  fallbackOwnerId,
} from './store'

export interface MockResult {
  status: number
  payload: unknown
}

// ── response helpers ────────────────────────────────────────────────────────

const ok = (data: unknown, status = 200): MockResult => ({
  status,
  payload: { success: true, data },
})

const fail = (error: string, status: number): MockResult => ({
  status,
  payload: { success: false, error },
})

const raw = (payload: unknown, status = 200): MockResult => ({ status, payload })

const unauthorized = (): MockResult => fail('Unauthorized', 401)
const forbidden = (): MockResult => fail('Forbidden', 403)
const notFound = (what: string): MockResult => fail(`${what} not found`, 404)

// ── body helpers ────────────────────────────────────────────────────────────

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {}
}

function str(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  return typeof value === 'string' ? value : undefined
}

function num(rec: Record<string, unknown>, key: string): number | undefined {
  const value = rec[key]
  return typeof value === 'number' ? value : undefined
}

function bool(rec: Record<string, unknown>, key: string): boolean | undefined {
  const value = rec[key]
  return typeof value === 'boolean' ? value : undefined
}

/** Any text field containing the trigger forces a simulated 500. */
function wantsServerError(rec: Record<string, unknown>): boolean {
  return Object.values(rec).some(
    (v) => typeof v === 'string' && v.includes(MOCK_SERVER_ERROR_TRIGGER),
  )
}

function missing(rec: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = str(rec, key)
    if (!value || !value.trim()) return `${key} is required`
  }
  return null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function paginate<T>(items: T[], page: number, limit: number) {
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const start = (page - 1) * limit
  return {
    items: items.slice(start, start + limit),
    pagination: { page, limit, total, totalPages },
  }
}

function intParam(params: URLSearchParams, key: string, fallback: number): number {
  const parsed = Number.parseInt(params.get(key) ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function publicUser(user: MockUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    workspaceId: user.workspaceId,
    role: user.role,
    emailVerified: user.emailVerified,
  }
}

// ── metrics ─────────────────────────────────────────────────────────────────

function emptyStageCounts() {
  return { NEW: 0, CONTACTED: 0, REPLIED: 0, MEETING: 0, CLOSED: 0 }
}

function countStages(leads: Lead[]) {
  const counts = emptyStageCounts()
  for (const lead of leads) {
    if (lead.stage in counts) counts[lead.stage as keyof typeof counts] += 1
  }
  return counts
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10
}

function buildMetrics(): UserMetrics | AdminMetrics {
  const db = getDb()
  const admin = isAdmin()
  const me = getCurrentUser()

  const leads = admin ? db.leads : db.leads.filter((l) => l.ownerId === me?.id)
  const emails = admin ? db.emails : db.emails.filter((e) => e.sentById === me?.id)
  const followUps = admin ? db.followUps : db.followUps.filter((f) => f.userId === me?.id)

  // Mirrors the real metrics rule: FAILED rows are excluded from "sent".
  const sent = emails.filter((e) => e.status !== 'FAILED' && e.status !== 'SCHEDULED')
  const opened = sent.filter((e) => Boolean(e.openedAt))
  const replied = sent.filter((e) => Boolean(e.repliedAt))
  const clicked = sent.filter((e) => e.status === 'CLICKED')
  const bounced = sent.filter((e) => Boolean(e.bouncedAt))

  const now = Date.now()
  const pending = followUps.filter((f) => !f.done)
  const overdue = pending.filter((f) => new Date(f.scheduledAt).getTime() < now)

  const base = {
    totalLeads: leads.length,
    totalEmailsSent: sent.length,
    openRate: rate(opened.length, sent.length),
    replyRate: rate(replied.length, sent.length),
    clickRate: rate(clicked.length, sent.length),
    followUpsDue: pending.length,
    followUpsOverdue: overdue.length,
    leadsPerStage: countStages(leads),
  }

  if (!admin) return base satisfies UserMetrics

  const perUser = new Map<string, number>()
  for (const email of sent) {
    if (email.sentById) perUser.set(email.sentById, (perUser.get(email.sentById) ?? 0) + 1)
  }
  let topPerformer: AdminMetrics['topPerformer'] = null
  for (const [userId, emailCount] of perUser) {
    if (!topPerformer || emailCount > topPerformer.emailCount) {
      const user = db.users.find((u) => u.id === userId)
      topPerformer = { userId, name: user?.name ?? 'Unknown', emailCount }
    }
  }

  return {
    ...base,
    totalUsers: db.users.length,
    bounceRate: rate(bounced.length, sent.length),
    topPerformer,
    campaignStats: db.campaigns.map((c) => {
      const rows = db.emails.filter((e) => e.campaignId === c.id)
      return {
        campaignId: c.id,
        name: c.name,
        sent: rows.filter((e) => e.status !== 'FAILED' && e.status !== 'SCHEDULED').length,
        opened: rows.filter((e) => Boolean(e.openedAt)).length,
        replied: rows.filter((e) => Boolean(e.repliedAt)).length,
        bounced: rows.filter((e) => Boolean(e.bouncedAt)).length,
      }
    }),
    senderAccountStats: db.senderAccounts.map((a) => ({
      accountId: a.id,
      email: a.email,
      warmupStatus: a.warmupStatus as AdminMetrics['senderAccountStats'][number]['warmupStatus'],
      dailySent: a.dailySent,
      dailyLimit: a.dailyLimit,
    })),
  } satisfies AdminMetrics
}

function buildOnboarding() {
  const db = getDb()
  const me = getCurrentUser()
  return [
    { key: 'email_verified', label: 'Verify your email', done: me?.emailVerified ?? false, href: null },
    { key: 'sender_account', label: 'Add a sender account', done: db.senderAccounts.length > 0, href: '/sender-accounts' },
    { key: 'first_lead', label: 'Add your first lead', done: db.leads.length > 0, href: '/leads' },
    { key: 'first_template', label: 'Create an email template', done: db.templates.length > 0, href: '/templates' },
    { key: 'first_campaign', label: 'Create a campaign', done: db.campaigns.length > 0, href: '/campaigns' },
    { key: 'first_email', label: 'Send your first email', done: db.emails.length > 0, href: '/campaigns' },
  ]
}

function logActivity(action: string, description: string): void {
  const db = getDb()
  const me = getCurrentUser()
  db.activity.unshift({
    id: nextId('act'),
    action,
    description,
    createdAt: nowIso(),
    userId: me?.id ?? fallbackOwnerId(),
    user: { name: me?.name ?? 'System' },
  })
}

// ── auth routes (bare shapes, no success envelope) ──────────────────────────

function handleAuth(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const rec = asRecord(body)
  const db = getDb()

  if (path === '/api/auth/login' && method === 'POST') {
    const email = str(rec, 'email')
    const password = str(rec, 'password')
    if (!email || !password) return raw({ error: 'email and password are required' }, 400)
    const user = db.users.find((u) => u.email.toLowerCase() === email.toLowerCase())
    // Mock mode accepts any password of a realistic length for a known demo
    // address. No password is ever stored or compared against a hash.
    if (!user || password.length < MOCK_MIN_PASSWORD_LENGTH) {
      return raw({ error: 'Invalid credentials' }, 401)
    }
    signIn(user.id)
    return raw({ user: publicUser(user) })
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    signOut()
    return raw({ success: true })
  }

  if (path === '/api/auth/refresh' && method === 'POST') {
    // Mock mode issues no tokens, so a refresh can only confirm an active
    // session; when signed out it fails exactly like the real endpoint.
    return getCurrentUser() ? raw({}) : raw({ error: 'Invalid refresh token' }, 401)
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const me = getCurrentUser()
    return me ? raw({ user: publicUser(me) }) : raw({ error: 'Unauthorized' }, 401)
  }

  if (path === '/api/auth/register' && method === 'POST') {
    const err = missing(rec, ['name', 'email', 'password', 'workspaceName'])
    if (err) return raw({ error: err }, 400)
    const email = str(rec, 'email') as string
    const password = str(rec, 'password') as string
    if (!EMAIL_RE.test(email)) return raw({ error: 'Enter a valid email address' }, 400)
    if (password.length < MOCK_MIN_PASSWORD_LENGTH) {
      return raw({ error: `Password must be at least ${MOCK_MIN_PASSWORD_LENGTH} characters` }, 400)
    }
    if (db.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      return raw({ error: 'An account with that email already exists' }, 409)
    }
    const user: MockUser = {
      id: nextId('usr'),
      name: str(rec, 'name') as string,
      email,
      role: 'ADMIN',
      emailVerified: false,
      workspaceId: WORKSPACE_ID,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    db.users.push(user)
    signIn(user.id)
    logActivity('MEMBER_INVITED', `Registered ${user.email}`)
    return raw({ user: publicUser(user) }, 201)
  }

  if (path === '/api/auth/forgot-password' && method === 'POST') {
    const email = str(rec, 'email')
    if (!email || !EMAIL_RE.test(email)) return raw({ error: 'Enter a valid email address' }, 400)
    // The real endpoint always answers the same way so addresses cannot be
    // enumerated. The reset link is a mock token, not a credential.
    return raw({
      message: 'If that address exists, a reset link has been sent.',
      resetUrl: '/reset-password?token=mock-reset-token',
    })
  }

  if (path === '/api/auth/reset-password' && method === 'POST') {
    const token = str(rec, 'token')
    const newPassword = str(rec, 'newPassword')
    if (!token) return raw({ error: 'Reset token is missing or expired' }, 400)
    if (!newPassword || newPassword.length < MOCK_MIN_PASSWORD_LENGTH) {
      return raw({ error: `Password must be at least ${MOCK_MIN_PASSWORD_LENGTH} characters` }, 400)
    }
    return raw({ message: 'Password reset successful' })
  }

  if (path === '/api/auth/verify-email' && method === 'GET') {
    const token = params.get('token')
    if (!token) return raw({ success: false, error: 'No verification token found' }, 400)
    const me = getCurrentUser()
    if (me) me.emailVerified = true
    return raw({ success: true, message: 'Email verified successfully' })
  }

  return null
}

// ── entity routes ───────────────────────────────────────────────────────────

function findLead(id: string): Lead | undefined {
  return getDb().leads.find((l) => l.id === id)
}

function handleLeads(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/leads/replies' && method === 'GET') {
    const items = db.leads.filter((l) => Boolean(l.repliedAt) && !l.replyHandled)
    return ok(paginate(items, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/leads/replies/count' && method === 'GET') {
    return ok({ count: db.leads.filter((l) => Boolean(l.repliedAt) && !l.replyHandled).length })
  }

  if (path === '/api/leads/import' && method === 'POST') {
    const rows = Array.isArray(rec['leads']) ? (rec['leads'] as unknown[]) : []
    if (rows.length === 0) return fail('No rows to import', 400)
    let imported = 0
    let skipped = 0
    let errors = 0
    for (const row of rows) {
      const r = asRecord(row)
      const email = str(r, 'email')
      if (!email || !EMAIL_RE.test(email)) { errors += 1; continue }
      if (db.leads.some((l) => l.email.toLowerCase() === email.toLowerCase())) { skipped += 1; continue }
      db.leads.unshift(makeLead(r))
      imported += 1
    }
    logActivity('LEAD_CREATED', `Imported ${imported} lead(s) from CSV`)
    return ok({ imported, skipped, errors })
  }

  if (path === '/api/leads' && method === 'GET') {
    const q = (params.get('q') ?? '').trim().toLowerCase()
    const stage = params.get('stage')
    let items = db.leads
    if (stage) items = items.filter((l) => l.stage === stage)
    if (q) {
      items = items.filter((l) =>
        `${l.firstName} ${l.lastName} ${l.email} ${l.company}`.toLowerCase().includes(q),
      )
    }
    return ok(paginate(items, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/leads' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['firstName', 'lastName', 'email', 'company'])
    if (err) return fail(err, 400)
    const email = str(rec, 'email') as string
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
    if (db.leads.some((l) => l.email.toLowerCase() === email.toLowerCase())) {
      return fail('A lead with that email already exists', 409)
    }
    const lead = makeLead(rec)
    db.leads.unshift(lead)
    logActivity('LEAD_CREATED', `Added lead ${lead.firstName} ${lead.lastName} (${lead.company})`)
    return ok(lead, 201)
  }

  const detail = /^\/api\/leads\/([^/]+)$/.exec(path)
  if (detail) {
    const lead = findLead(detail[1] as string)
    if (!lead) return notFound('Lead')

    if (method === 'GET') return ok(lead)

    if (method === 'PATCH') {
      if (wantsServerError(rec)) return fail('Internal server error', 500)
      const email = str(rec, 'email')
      if (email !== undefined && !EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
      applyLeadPatch(lead, rec)
      if (str(rec, 'stage')) {
        logActivity('LEAD_STAGE_CHANGED', `Moved ${lead.firstName} ${lead.lastName} to ${lead.stage}`)
      }
      return ok(lead)
    }

    if (method === 'DELETE') {
      db.leads = db.leads.filter((l) => l.id !== lead.id)
      db.followUps = db.followUps.filter((f) => f.leadId !== lead.id)
      db.campaignLeads = db.campaignLeads.filter((cl) => cl.leadId !== lead.id)
      logActivity('LEAD_DELETED', `Deleted lead ${lead.firstName} ${lead.lastName}`)
      return ok(null)
    }
  }

  const sub = /^\/api\/leads\/([^/]+)\/([^/]+)$/.exec(path)
  if (sub) {
    const lead = findLead(sub[1] as string)
    const action = sub[2] as string
    if (!lead) return notFound('Lead')

    if (action === 'unsubscribe' && method === 'POST') {
      lead.unsubscribed = true
      lead.updatedAt = nowIso()
      logActivity('LEAD_UNSUBSCRIBED', `${lead.firstName} ${lead.lastName} unsubscribed`)
      return ok(lead)
    }

    if (action === 'mark-replied' && method === 'POST') {
      lead.repliedAt = nowIso()
      lead.replyHandled = false
      lead.stage = 'REPLIED'
      lead.updatedAt = nowIso()
      return ok(lead)
    }

    if (action === 'mark-handled' && method === 'POST') {
      lead.replyHandled = true
      lead.updatedAt = nowIso()
      return ok(lead)
    }

    if (action === 'replies' && method === 'GET') {
      // Matches the real route: reply bodies are admin-only.
      if (!isAdmin()) return forbidden()
      return ok(getDb().replies.filter((r) => r.leadId === lead.id))
    }

    if (action === 'send' && method === 'POST') {
      if (lead.unsubscribed) return fail('Lead has unsubscribed', 422)
      const err = missing(rec, ['senderAccountId', 'subject', 'body'])
      if (err) return fail(err, 400)
      if (wantsServerError(rec)) return fail('Email provider rejected the message', 500)
      // Simulated only — no provider is contacted and no message leaves the app.
      const log = makeEmailLog(lead, str(rec, 'subject') as string, str(rec, 'body') as string, str(rec, 'senderAccountId') as string)
      db.emails.unshift(log)
      if (lead.stage === 'NEW') lead.stage = 'CONTACTED'
      lead.emailStatus = 'SENT'
      lead.updatedAt = nowIso()
      logActivity('EMAIL_SENT', `Sent "${log.subject}" to ${lead.firstName} ${lead.lastName}`)
      return ok({ emailLogId: log.id, messageId: `mock-${log.id}@example.invalid`, provider: 'mock' })
    }
  }

  return null
}

function makeLead(rec: Record<string, unknown>): Lead {
  const now = nowIso()
  return {
    id: nextId('lead'),
    firstName: str(rec, 'firstName') ?? '',
    lastName: str(rec, 'lastName') ?? '',
    email: str(rec, 'email') ?? '',
    company: str(rec, 'company') ?? '',
    phone: str(rec, 'phone') ?? null,
    linkedinUrl: str(rec, 'linkedinUrl') ?? null,
    notes: str(rec, 'notes') ?? null,
    stage: str(rec, 'stage') ?? 'NEW',
    unsubscribed: false,
    emailStatus: undefined,
    repliedAt: null,
    replyHandled: false,
    country: str(rec, 'country') ?? null,
    subscribers: num(rec, 'subscribers') ?? null,
    channelUrl: str(rec, 'channelUrl') ?? null,
    ownerId: fallbackOwnerId(),
    workspaceId: WORKSPACE_ID,
    createdAt: now,
    updatedAt: now,
  }
}

function applyLeadPatch(lead: Lead, rec: Record<string, unknown>): void {
  const fields = ['firstName', 'lastName', 'email', 'company', 'phone', 'linkedinUrl', 'notes', 'stage', 'country', 'channelUrl'] as const
  for (const field of fields) {
    const value = str(rec, field)
    if (value !== undefined) lead[field] = value
  }
  const subscribers = num(rec, 'subscribers')
  if (subscribers !== undefined) lead.subscribers = subscribers
  lead.updatedAt = nowIso()
}

function makeEmailLog(lead: Lead, subject: string, body: string, senderAccountId: string): EmailLog {
  const me = getCurrentUser()
  return {
    id: nextId('eml'),
    to: lead.email,
    subject,
    body,
    status: 'SENT',
    leadId: lead.id,
    senderAccountId,
    sentById: me?.id ?? fallbackOwnerId(),
    sentBy: { name: me?.name ?? 'Demo User' },
    createdAt: nowIso(),
  }
}

function handleCampaigns(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/campaigns' && method === 'GET') {
    return ok(paginate(db.campaigns, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/campaigns' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['name', 'subject', 'body', 'fromEmail'])
    if (err) return fail(err, 400)
    const now = nowIso()
    const campaign: Campaign = {
      id: nextId('cmp'),
      name: str(rec, 'name') as string,
      subject: str(rec, 'subject') as string,
      body: str(rec, 'body') as string,
      fromEmail: str(rec, 'fromEmail') as string,
      status: 'DRAFT',
      dailyLimit: num(rec, 'dailyLimit') ?? 50,
      followUpDays: num(rec, 'followUpDays') ?? 3,
      senderAccountId: str(rec, 'senderAccountId'),
      templateId: str(rec, 'templateId'),
      ownerId: fallbackOwnerId(),
      workspaceId: WORKSPACE_ID,
      createdAt: now,
      updatedAt: now,
    }
    db.campaigns.unshift(campaign)
    logActivity('CAMPAIGN_CREATED', `Created campaign "${campaign.name}"`)
    return ok(campaign, 201)
  }

  const detail = /^\/api\/campaigns\/([^/]+)$/.exec(path)
  if (detail) {
    const campaign = db.campaigns.find((c) => c.id === detail[1])
    if (!campaign) return notFound('Campaign')
    if (method === 'GET') return ok(campaign)
    if (method === 'PATCH') {
      if (wantsServerError(rec)) return fail('Internal server error', 500)
      for (const field of ['name', 'subject', 'body', 'fromEmail', 'status', 'senderAccountId', 'templateId'] as const) {
        const value = str(rec, field)
        if (value !== undefined) campaign[field] = value
      }
      for (const field of ['dailyLimit', 'followUpDays'] as const) {
        const value = num(rec, field)
        if (value !== undefined) campaign[field] = value
      }
      campaign.updatedAt = nowIso()
      return ok(campaign)
    }
    if (method === 'DELETE') {
      db.campaigns = db.campaigns.filter((c) => c.id !== campaign.id)
      db.campaignLeads = db.campaignLeads.filter((cl) => cl.campaignId !== campaign.id)
      logActivity('CAMPAIGN_DELETED', `Deleted campaign "${campaign.name}"`)
      return ok(null)
    }
  }

  const status = /^\/api\/campaigns\/([^/]+)\/status$/.exec(path)
  if (status && method === 'PATCH') {
    const campaign = db.campaigns.find((c) => c.id === status[1])
    if (!campaign) return notFound('Campaign')
    const next = str(rec, 'status')
    if (!next) return fail('status is required', 400)
    campaign.status = next
    campaign.updatedAt = nowIso()
    logActivity('CAMPAIGN_STATUS', `Set campaign "${campaign.name}" to ${next}`)
    return ok(campaign)
  }

  const send = /^\/api\/campaigns\/([^/]+)\/send$/.exec(path)
  if (send && method === 'POST') {
    const campaign = db.campaigns.find((c) => c.id === send[1])
    if (!campaign) return notFound('Campaign')
    if (!campaign.senderAccountId) return fail('Select a sender account before sending', 400)
    // Simulated dispatch: rows are written locally, nothing is transmitted.
    const rows = db.campaignLeads.filter((cl) => cl.campaignId === campaign.id && cl.status === 'PENDING')
    let sent = 0
    let skipped = 0
    for (const row of rows) {
      const lead = findLead(row.leadId)
      if (!lead || lead.unsubscribed) { skipped += 1; continue }
      row.status = 'SENT'
      row.sentAt = nowIso()
      db.emails.unshift({
        ...makeEmailLog(lead, campaign.subject, campaign.body, campaign.senderAccountId),
        campaignId: campaign.id,
      })
      sent += 1
    }
    campaign.updatedAt = nowIso()
    logActivity('EMAIL_SENT', `Dispatched campaign "${campaign.name}" (${sent} simulated)`)
    return ok({ sent, failed: 0, skipped })
  }

  const addLead = /^\/api\/campaigns\/([^/]+)\/leads$/.exec(path)
  if (addLead && method === 'POST') {
    const campaign = db.campaigns.find((c) => c.id === addLead[1])
    if (!campaign) return notFound('Campaign')
    const leadId = str(rec, 'leadId')
    if (!leadId) return fail('leadId is required', 400)
    const lead = findLead(leadId)
    if (!lead) return notFound('Lead')
    if (db.campaignLeads.some((cl) => cl.campaignId === campaign.id && cl.leadId === leadId)) {
      return fail('Lead is already in this campaign', 409)
    }
    const row = { id: nextId('cl'), campaignId: campaign.id, leadId, status: 'PENDING', sentAt: null }
    db.campaignLeads.push(row)
    return ok(row, 201)
  }

  const removeLead = /^\/api\/campaigns\/([^/]+)\/leads\/([^/]+)$/.exec(path)
  if (removeLead && method === 'DELETE') {
    db.campaignLeads = db.campaignLeads.filter(
      (cl) => !(cl.campaignId === removeLead[1] && cl.leadId === removeLead[2]),
    )
    return ok(null)
  }

  return null
}

function handleTemplates(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/templates' && method === 'GET') {
    return ok(paginate(db.templates, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/templates' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['name', 'subject', 'body'])
    if (err) return fail(err, 400)
    const now = nowIso()
    const template: Template = {
      id: nextId('tpl'),
      name: str(rec, 'name') as string,
      subject: str(rec, 'subject') as string,
      body: str(rec, 'body') as string,
      variables: Array.isArray(rec['variables']) ? (rec['variables'] as string[]) : [],
      ownerId: fallbackOwnerId(),
      workspaceId: WORKSPACE_ID,
      createdAt: now,
      updatedAt: now,
    }
    db.templates.unshift(template)
    logActivity('TEMPLATE_CREATED', `Created template "${template.name}"`)
    return ok(template, 201)
  }

  const detail = /^\/api\/templates\/([^/]+)$/.exec(path)
  if (detail) {
    const template = db.templates.find((t) => t.id === detail[1])
    if (!template) return notFound('Template')
    if (method === 'GET') return ok(template)
    if (method === 'PATCH') {
      if (wantsServerError(rec)) return fail('Internal server error', 500)
      for (const field of ['name', 'subject', 'body'] as const) {
        const value = str(rec, field)
        if (value !== undefined) template[field] = value
      }
      if (Array.isArray(rec['variables'])) template.variables = rec['variables'] as string[]
      template.updatedAt = nowIso()
      logActivity('TEMPLATE_UPDATED', `Updated template "${template.name}"`)
      return ok(template)
    }
    if (method === 'DELETE') {
      db.templates = db.templates.filter((t) => t.id !== template.id)
      return ok(null)
    }
  }

  return null
}

function handleSenderAccounts(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/sender-accounts' && method === 'GET') {
    return ok(paginate(db.senderAccounts, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/sender-accounts' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['email', 'name'])
    if (err) return fail(err, 400)
    const email = str(rec, 'email') as string
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
    if (db.senderAccounts.some((a) => a.email.toLowerCase() === email.toLowerCase())) {
      return fail('That sender address is already configured', 409)
    }
    const now = nowIso()
    const account: SenderAccount = {
      id: nextId('snd'),
      email,
      name: str(rec, 'name') as string,
      dailyLimit: num(rec, 'dailyLimit') ?? 50,
      dailySent: 0,
      isActive: true,
      warmupStatus: 'COLD',
      ownerId: fallbackOwnerId(),
      workspaceId: WORKSPACE_ID,
      createdAt: now,
      updatedAt: now,
    }
    db.senderAccounts.unshift(account)
    logActivity('SENDER_CREATED', `Added sender account ${account.email}`)
    return ok(account, 201)
  }

  const verify = /^\/api\/sender-accounts\/([^/]+)\/verify$/.exec(path)
  if (verify && method === 'POST') {
    const account = db.senderAccounts.find((a) => a.id === verify[1])
    if (!account) return notFound('Sender account')
    // No provider call — the result is fabricated locally.
    account.warmupStatus = account.warmupStatus === 'COLD' ? 'WARMING' : account.warmupStatus
    account.updatedAt = nowIso()
    logActivity('SENDER_VERIFIED', `Verified sender account ${account.email}`)
    return ok({ ok: true, message: 'Sender verified (simulated — no provider contacted)' })
  }

  const warmup = /^\/api\/sender-accounts\/([^/]+)\/warmup$/.exec(path)
  if (warmup && method === 'PATCH') {
    const account = db.senderAccounts.find((a) => a.id === warmup[1])
    if (!account) return notFound('Sender account')
    const status = str(rec, 'status')
    if (!status) return fail('status is required', 400)
    account.warmupStatus = status
    account.updatedAt = nowIso()
    return ok(account)
  }

  const detail = /^\/api\/sender-accounts\/([^/]+)$/.exec(path)
  if (detail) {
    const account = db.senderAccounts.find((a) => a.id === detail[1])
    if (!account) return notFound('Sender account')
    if (method === 'GET') return ok(account)
    if (method === 'PATCH') {
      const name = str(rec, 'name')
      if (name !== undefined) account.name = name
      const limit = num(rec, 'dailyLimit')
      if (limit !== undefined) account.dailyLimit = limit
      const active = bool(rec, 'isActive')
      if (active !== undefined) account.isActive = active
      const warmupStatus = str(rec, 'warmupStatus')
      if (warmupStatus !== undefined) account.warmupStatus = warmupStatus
      account.updatedAt = nowIso()
      return ok(account)
    }
    if (method === 'DELETE') {
      db.senderAccounts = db.senderAccounts.filter((a) => a.id !== account.id)
      return ok(null)
    }
  }

  return null
}

function handleFollowUps(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/followups' && method === 'GET') {
    const wantDone = params.get('done') === 'true'
    return ok(db.followUps.filter((f) => f.done === wantDone))
  }

  if (path === '/api/followups' && method === 'POST') {
    const err = missing(rec, ['leadId', 'scheduledAt'])
    if (err) return fail(err, 400)
    const lead = findLead(str(rec, 'leadId') as string)
    if (!lead) return notFound('Lead')
    const followUp: FollowUp = {
      id: nextId('fup'),
      scheduledAt: str(rec, 'scheduledAt') as string,
      note: str(rec, 'note') ?? null,
      done: false,
      completedAt: null,
      leadId: lead.id,
      userId: fallbackOwnerId(),
      lead: { firstName: lead.firstName, lastName: lead.lastName, company: lead.company },
    }
    db.followUps.push(followUp)
    return ok(followUp, 201)
  }

  const done = /^\/api\/followups\/([^/]+)\/done$/.exec(path)
  if (done && method === 'POST') {
    const followUp = db.followUps.find((f) => f.id === done[1])
    if (!followUp) return notFound('Follow-up')
    followUp.done = true
    followUp.completedAt = nowIso()
    logActivity('FOLLOWUP_COMPLETED', `Completed follow-up for ${followUp.lead.firstName} ${followUp.lead.lastName}`)
    return ok(followUp)
  }

  const detail = /^\/api\/followups\/([^/]+)$/.exec(path)
  if (detail) {
    const followUp = db.followUps.find((f) => f.id === detail[1])
    if (!followUp) return notFound('Follow-up')
    if (method === 'PATCH') {
      const scheduledAt = str(rec, 'scheduledAt')
      if (scheduledAt !== undefined) followUp.scheduledAt = scheduledAt
      const note = str(rec, 'note')
      if (note !== undefined) followUp.note = note
      return ok(followUp)
    }
    if (method === 'DELETE') {
      db.followUps = db.followUps.filter((f) => f.id !== followUp.id)
      return ok(null)
    }
  }

  return null
}

function handleWorkspace(method: string, path: string, body: unknown): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)

  if (path === '/api/workspace' && method === 'GET') return ok(db.workspace)

  if (path === '/api/workspace' && method === 'PATCH') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const name = str(rec, 'name')
    if (name !== undefined) {
      if (!name.trim()) return fail('Workspace name is required', 400)
      db.workspace.name = name
    }
    const provider = str(rec, 'emailProvider')
    if (provider === 'auto' || provider === 'brevo' || provider === 'resend') {
      db.workspace.emailProvider = provider
    }
    db.workspace.updatedAt = nowIso()
    return ok(db.workspace)
  }

  if (path === '/api/workspace/plan' && method === 'PATCH') {
    if (!isAdmin()) return forbidden()
    const plan = str(rec, 'plan')
    if (!plan) return fail('plan is required', 400)
    db.workspace.plan = plan
    db.workspace.updatedAt = nowIso()
    return ok(db.workspace)
  }

  if (path === '/api/workspace/members' && method === 'GET') {
    return ok(db.users.map((u): WorkspaceMember => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      workspaceId: u.workspaceId,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    })))
  }

  if (path === '/api/workspace/members' && method === 'POST') {
    if (!isAdmin()) return forbidden()
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['name', 'email', 'password'])
    if (err) return fail(err, 400)
    const email = str(rec, 'email') as string
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
    if ((str(rec, 'password') as string).length < MOCK_MIN_PASSWORD_LENGTH) {
      return fail(`Password must be at least ${MOCK_MIN_PASSWORD_LENGTH} characters`, 400)
    }
    if (db.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      return fail('A member with that email already exists', 409)
    }
    const role = str(rec, 'role') === 'ADMIN' ? 'ADMIN' : 'USER'
    // The submitted password is validated for shape and then discarded — mock
    // mode never stores or echoes it.
    const user: MockUser = {
      id: nextId('usr'),
      name: str(rec, 'name') as string,
      email,
      role,
      emailVerified: false,
      workspaceId: WORKSPACE_ID,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    db.users.push(user)
    logActivity('MEMBER_INVITED', `Invited ${user.email} as ${role}`)
    return ok(user, 201)
  }

  const member = /^\/api\/workspace\/members\/([^/]+)$/.exec(path)
  if (member && method === 'DELETE') {
    if (!isAdmin()) return forbidden()
    const id = member[1] as string
    if (id === getCurrentUser()?.id) return fail('You cannot remove yourself', 400)
    if (!db.users.some((u) => u.id === id)) return notFound('Member')
    db.users = db.users.filter((u) => u.id !== id)
    logActivity('MEMBER_REMOVED', `Removed member ${id}`)
    return ok(null)
  }

  return null
}

function handleMisc(method: string, path: string, params: URLSearchParams): MockResult | null {
  const db = getDb()

  if (path === '/api/metrics' && method === 'GET') return ok(buildMetrics())
  if (path === '/api/onboarding' && method === 'GET') return ok(buildOnboarding())

  if (path === '/api/activity' && method === 'GET') {
    const limit = intParam(params, 'limit', 50)
    const rows = isAdmin()
      ? db.activity
      : db.activity.filter((a) => a.userId === getCurrentUser()?.id)
    return ok(rows.slice(0, limit))
  }

  if (path === '/api/emails' && method === 'GET') {
    const limit = intParam(params, 'limit', 200)
    const leadId = params.get('leadId')
    const sentById = params.get('sentById')
    let items: EmailLog[] = db.emails
    if (leadId) items = items.filter((e) => e.leadId === leadId)
    if (sentById) items = items.filter((e) => e.sentById === sentById)
    return ok({ items: items.slice(0, limit), pagination: { page: 1, limit } })
  }

  const emailDetail = /^\/api\/emails\/([^/]+)$/.exec(path)
  if (emailDetail && method === 'GET') {
    const email = db.emails.find((e) => e.id === emailDetail[1])
    return email ? ok(email) : notFound('Email')
  }

  // Jobs and retries report state only; mock mode never executes a job.
  if (path === '/api/jobs/status' && method === 'GET') {
    return ok({ running: false, scheduler: 'disabled', jobs: [] })
  }
  if (path === '/api/jobs/run' && method === 'POST') {
    return ok({ started: false, message: 'Background jobs are disabled in mock mode' })
  }
  if (path === '/api/retries' && method === 'GET') return ok({ items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } })
  if (path === '/api/retries/run' && method === 'POST') {
    return ok({ processed: 0, message: 'Retry runner is disabled in mock mode' })
  }

  return null
}

/** Routes that stay reachable without a session, mirroring the real app. */
const PUBLIC_PREFIXES = ['/api/auth/', '/api/unsubscribe']

export function routeMockRequest(method: string, rawPath: string, body: unknown): MockResult {
  const url = new URL(rawPath, 'http://mock.local')
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const params = url.searchParams
  const upper = method.toUpperCase()

  const authResult = handleAuth(upper, path, params, body)
  if (authResult) return authResult

  if (path === '/api/unsubscribe') return ok({ message: 'You have been unsubscribed' })

  const isPublic = PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))
  if (!isPublic && !getCurrentUser()) return unauthorized()

  return (
    handleLeads(upper, path, params, body) ??
    handleCampaigns(upper, path, params, body) ??
    handleTemplates(upper, path, params, body) ??
    handleSenderAccounts(upper, path, params, body) ??
    handleFollowUps(upper, path, params, body) ??
    handleWorkspace(upper, path, body) ??
    handleMisc(upper, path, params) ??
    fail(`No mock handler for ${upper} ${path}`, 404)
  )
}
