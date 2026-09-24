import { mockBrandRecordVisible, accessibleMockBrands } from '../brandScope'
/**
 * Per-user performance routes.
 *
 * Admins see every member of the workspace and may filter by user, date range
 * and campaign/batch. A member may call the same endpoint but only ever
 * receives their own row — asking for somebody else is refused rather than
 * quietly returning the caller's own figures.
 */
import type { MyPerformance, UserPerformance } from '@/lib/workflow/types'
import type { EmailLog } from '@/lib/client/emails'
import { getCurrentUser, getDb, isAdmin } from '../store'
import { forbidden, type MockResult, ok, unauthorized, workspaceMemberIds } from './shared'

interface Filters {
  from: string | null
  to: string | null
  campaignId: string | null
  batchId: string | null
}

function withinRange(iso: string, filters: Filters): boolean {
  if (filters.from && iso < filters.from) return false
  // `to` is an inclusive calendar day, so compare against its end.
  if (filters.to && iso > `${filters.to}T23:59:59.999Z`) return false
  return true
}

function matches(email: EmailLog, filters: Filters): boolean {
  if (!mockBrandRecordVisible(email)) return false
  if (!withinRange(email.createdAt, filters)) return false
  if (filters.campaignId && email.campaignId !== filters.campaignId) return false
  if (filters.batchId && email.batchId !== filters.batchId) return false
  return true
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10
}

function performanceFor(userId: string, filters: Filters): UserPerformance {
  const db = getDb()
  const user = db.users.find((u) => u.id === userId)

  const emails = db.emails.filter((e) => e.sentById === userId && matches(e, filters))
  // "Attempted" counts every dispatch; "sent" counts provider acceptance only.
  const attempted = emails.filter((e) => e.status !== 'SCHEDULED')
  const sent = attempted.filter((e) => e.status !== 'FAILED')
  const delivered = sent.filter((e) => e.status !== 'BOUNCED')
  const opened = sent.filter((e) => Boolean(e.openedAt))
  const replied = sent.filter((e) => Boolean(e.repliedAt))
  const bounced = attempted.filter((e) => Boolean(e.bouncedAt) || e.status === 'BOUNCED')
  const failed = attempted.filter((e) => e.status === 'FAILED')

  const batches = db.batches.filter((b) => b.ownerId === userId && mockBrandRecordVisible(b))
  const contactedLeads = new Set(sent.map((e) => e.leadId))
  // Distinct leads, so several replies from one person count once — as on the server.
  const repliedLeads = new Set(replied.map((e) => e.leadId))
  const ownLeads = new Set(db.leads.filter((l) => l.ownerId === userId).map((l) => l.id))

  return {
    userId,
    name: user?.name ?? 'Unknown',
    email: user?.email ?? '',
    role: user?.role ?? 'USER',
    leadsOwned: db.leads.filter((l) => l.ownerId === userId && mockBrandRecordVisible(l)).length,
    emailsAttempted: attempted.length,
    // A multi-step sequence sends several emails to one lead, so "emails sent"
    // and "leads contacted" are genuinely different numbers.
    emailsAccepted: sent.length,
    uniqueLeadsContacted: contactedLeads.size,
    delivered: delivered.length,
    opened: opened.length,
    leadsReplied: repliedLeads.size,
    replyMessages: replied.length,
    // Attributed through the lead's owner, as on the server.
    manualReplyRecords: db.replies.filter((r) => r.source === 'MANUAL' && ownLeads.has(r.leadId)).length,
    // Denominator is unique leads contacted, not emails: following up three
    // times does not make a reply three times less likely to have happened.
    replyRate: rate(repliedLeads.size, contactedLeads.size),
    bounced: bounced.length,
    failed: failed.length,
    pendingFollowUps: db.followUps.filter((f) => f.userId === userId && !f.done && mockBrandRecordVisible(f)).length,
    activeBatches: batches.filter(
      (b) => !['COMPLETED', 'CANCELLED'].includes(b.state),
    ).length,
    activeCampaigns: db.campaigns.filter(
      (c) => c.ownerId === userId && c.status === 'ACTIVE' && mockBrandRecordVisible(c),
    ).length,
  }
}

/** Mirrors `myPerformance` on the server: the caller only, over visible brands. */
function myPerformanceFor(userId: string): MyPerformance {
  const row = performanceFor(userId, { from: null, to: null, campaignId: null, batchId: null })
  const sent = getDb().emails.filter((e) =>
    e.sentById === userId && mockBrandRecordVisible(e) && e.status !== 'SCHEDULED' && e.status !== 'FAILED')
  return {
    emailsSent: row.emailsAccepted,
    opened: row.opened,
    openRate: rate(row.opened, row.emailsAccepted),
    replied: row.leadsReplied,
    replyRate: row.replyRate,
    followUpsSent: sent.filter((e) => (e.batchStepNumber ?? 1) > 1).length,
    bounced: row.bounced,
    bounceRate: rate(row.bounced, row.emailsAccepted),
  }
}

export function handlePerformance(
  method: string,
  path: string,
  params: URLSearchParams,
): MockResult | null {
  if (path === '/api/performance/me' && method === 'GET') {
    const me = getCurrentUser()
    if (!me) return unauthorized()
    if (!accessibleMockBrands().length) return ok(myPerformanceFor('__nobody__'))
    return ok(myPerformanceFor(me.id))
  }
  if (path !== '/api/performance' || method !== 'GET') return null

  const db = getDb()
  const me = getCurrentUser()
  if (!me) return unauthorized()

  if (!accessibleMockBrands().length) return ok({ rows: [], isAdminView: isAdmin() })
  const filters: Filters = {
    from: params.get('from'),
    to: params.get('to'),
    campaignId: params.get('campaignId'),
    batchId: params.get('batchId'),
  }

  const requested = params.get('userId')

  if (!isAdmin()) {
    // Refuse rather than silently substituting the caller, so a member cannot
    // probe another user's figures through the mock API.
    if (requested && requested !== me.id) return forbidden()
    return ok({ rows: [performanceFor(me.id, filters)], isAdminView: false })
  }

  // Admins report on their own workspace only.
  const colleagues = workspaceMemberIds(me.workspaceId)
  const inWorkspace = db.users.filter((u) => colleagues.has(u.id))
  const targets = requested
    ? inWorkspace.filter((u) => u.id === requested)
    : inWorkspace
  const rows = targets.map((u) => performanceFor(u.id, filters))
  return ok({ rows, isAdminView: true })
}
