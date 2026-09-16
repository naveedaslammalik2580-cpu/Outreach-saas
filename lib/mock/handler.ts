import { mockAddressSuppressed } from './brandScope'
import { mockBrandAccess, mockBrandRecordVisible, withMockBrandScope } from './brandScope'
import { handleBrands } from './brands'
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
import { MOCK_MIN_PASSWORD_LENGTH } from './config'
import { splitLeadName } from '@/lib/leads/name'
import { templateNameFromSubject } from '@/lib/templates/name'
import { WORKSPACE_ID, type MockUser } from './data'
import {
  LEAD_QUALIFICATIONS,
  QUALIFICATION_META,
  type LeadQualification,
  type StopReason,
} from '@/lib/workflow/types'
import { isRecipientComplete, stopRemainingSteps } from '@/lib/workflow/sequence'
import {
  SENDER_DAILY_SUCCESS_THRESHOLD,
} from '@/lib/workflow/constants'
import { incrementSenderSuccess, successCount } from './handlers/batches'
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
import {
  asRecord,
  bool,
  EMAIL_RE,
  fail,
  findOwned,
  forbidden,
  intParam,
  missing,
  type MockResult,
  notFound,
  num,
  ok,
  paginate,
  raw,
  str,
  unauthorized,
  visibleTo,
  wantsServerError,
  workspaceMemberIds,
} from './handlers/shared'
import { handleBatches, sendersFor } from './handlers/batches'
import { handleNotifications } from './handlers/notifications'
import { handlePerformance } from './handlers/performance'
import { handleDevClock } from './handlers/devClock'
import { handleLeadImport } from './handlers/leadImport'
import { notify, notifyOwnerAndAdmins } from './handlers/notify'


export type { MockResult }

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

  const leads = visibleTo(db.leads, l => l.ownerId)
  const emails = visibleTo(db.emails, e => e.ownerId ?? e.sentById)
  const followUps = visibleTo(db.followUps, f => f.userId)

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
      defaultSenderAccountId: null,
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
  const me = getCurrentUser()
  if (!me) return unauthorized()

  // A member only ever sees replies to their own leads.
  const repliesQueue = (handled = false) =>
    visibleTo(db.leads, (l) => l.ownerId).filter(
      (l) => Boolean(l.repliedAt) && Boolean(l.replyHandled) === handled,
    )

  if (path === '/api/leads/replies' && method === 'GET') {
    const ownerId = params.get('ownerId')
    if (ownerId && !isAdmin() && ownerId !== me.id) return forbidden()
    if (ownerId && !workspaceMemberIds(me.workspaceId).has(ownerId)) return notFound('Member')
    const items = repliesQueue(params.get('handled') === 'true').filter((lead) => !ownerId || lead.ownerId === ownerId)
      .map((lead) => ({ ...lead, owner: { name: db.users.find((u) => u.id === lead.ownerId)?.name ?? 'Unknown owner' } }))
    return ok(paginate(items, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/leads/replies/count' && method === 'GET') {
    return ok({ count: repliesQueue().length })
  }

  if (path === '/api/leads' && method === 'GET') {
    const q = (params.get('q') ?? '').trim().toLowerCase()
    const stage = params.get('stage')
    let items = visibleTo(db.leads, (l) => l.ownerId)
    const ownerId = params.get('ownerId')
    if (ownerId) {
      // Members may only ever filter to themselves.
      if (!isAdmin() && ownerId !== getCurrentUser()?.id) return forbidden()
      items = items.filter((l) => l.ownerId === ownerId)
    }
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
    // Mirrors the real API: only the email is required.
    const err = missing(rec, ['email'])
    if (err) return fail(err, 400)
    const email = str(rec, 'email') as string
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
    // Duplicate key is workspaceId + ownerId + normalized email, so two users
    // in the same workspace may each own a lead with the same address.
    const newOwnerId = fallbackOwnerId()
    if (
      db.leads.some(
        (l) => l.brandId === str(rec, 'brandId') && l.ownerId === newOwnerId && l.email.toLowerCase() === email.toLowerCase(),
      )
    ) {
      return fail('You already have a lead with that email address', 409)
    }
    const lead = { ...makeLead(rec), brandId: str(rec, 'brandId') }
    db.leads.unshift(lead)
    logActivity('LEAD_CREATED', `Added lead ${lead.firstName} ${lead.lastName} (${lead.company})`)
    return ok(lead, 201)
  }

  const detail = /^\/api\/leads\/([^/]+)$/.exec(path)
  if (detail) {
    // Another user's lead reports 404, so its existence is not disclosed.
    const owned = findOwned(db.leads, detail[1] as string, (l) => l.id, (l) => l.ownerId)
    if ('error' in owned) return owned.error
    const lead = owned.record

    if (method === 'GET') return ok(lead)

    if (method === 'PATCH') {
      if (wantsServerError(rec)) return fail('Internal server error', 500)
      const email = str(rec, 'email')
      if (email !== undefined && !EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)

      // Reassignment is admin-only, and must not hand the destination user a
      // duplicate. Another user's lead is never modified to make room.
      const newOwner = str(rec, 'ownerId')
      if (newOwner !== undefined && newOwner !== lead.ownerId) {
        if (!isAdmin()) return forbidden()
        if (!db.users.some((u) => u.id === newOwner)) return notFound('Member')
        const clash = db.leads.find(
          (l) =>
            l.ownerId === newOwner &&
            l.id !== lead.id &&
            l.email.toLowerCase() === (email ?? lead.email).toLowerCase(),
        )
        if (clash) {
          return fail(
            `That user already owns a lead with ${clash.email}. Reassignment was blocked so neither lead is changed.`,
            409,
          )
        }
        lead.ownerId = newOwner
      }

      // The owner may not end up with two leads sharing one address.
      if (email !== undefined && email.toLowerCase() !== lead.email.toLowerCase()) {
        const dup = db.leads.some(
          (l) =>
            l.ownerId === lead.ownerId &&
            l.id !== lead.id &&
            l.email.toLowerCase() === email.toLowerCase(),
        )
        if (dup) return fail('You already have a lead with that email address', 409)
      }

      applyLeadPatch(lead, rec)
      if (str(rec, 'stage')) {
        logActivity('LEAD_STAGE_CHANGED', `Moved ${lead.firstName} ${lead.lastName} to ${lead.stage}`)
      }
      return ok(lead)
    }

    if (method === 'DELETE') {
      // Cancel work that has not happened yet...
      const cancelled = stopSequencesForLead(lead.id, 'LEAD_DELETED')
      db.leads = db.leads.filter((l) => l.id !== lead.id)
      db.followUps = db.followUps.filter((f) => f.leadId !== lead.id)
      db.campaignLeads = db.campaignLeads.filter((cl) => cl.leadId !== lead.id)

      // ...but keep what already happened. Email logs and replies stay so send
      // history, attribution and reply counts remain truthful; views tolerate a
      // missing lead. Another user's lead with the same address is untouched.
      logActivity(
        'LEAD_DELETED',
        `Deleted lead ${lead.firstName} ${lead.lastName}${cancelled > 0 ? ` and cancelled ${cancelled} pending step${cancelled === 1 ? '' : 's'}` : ''}. Sent history was kept.`,
      )
      return ok({ cancelledSteps: cancelled })
    }
  }

  const sub = /^\/api\/leads\/([^/]+)\/([^/]+)$/.exec(path)
  if (sub) {
    const ownedLead = findOwned(db.leads, sub[1] as string, (l) => l.id, (l) => l.ownerId)
    if ('error' in ownedLead) return ownedLead.error
    const lead = ownedLead.record
    const action = sub[2] as string

    if (action === 'unsubscribe' && method === 'POST') {
      lead.unsubscribed = true
      lead.updatedAt = nowIso()
      logActivity('LEAD_UNSUBSCRIBED', `${lead.firstName} ${lead.lastName} unsubscribed`)
      notifyOwnerAndAdmins({
        brandId: lead.brandId,
        userId: lead.ownerId,
        type: 'LEAD_UNSUBSCRIBED',
        title: 'Lead unsubscribed',
        message: `${lead.firstName} ${lead.lastName} unsubscribed and will be skipped in future batches.`,
        href: '/leads',
        dedupeKey: `unsub:${lead.id}`,
      })
      return ok(lead)
    }

    if (action === 'mark-replied' && method === 'POST') {
      lead.repliedAt = nowIso()
      lead.replyHandled = false
      lead.stage = 'REPLIED'
      lead.updatedAt = nowIso()
      stopSequencesForLead(lead.id, 'LEAD_REPLIED')
      notifyOwnerAndAdmins({
        brandId: lead.brandId,
        userId: lead.ownerId,
        type: 'NEW_REPLY',
        title: `New reply from ${lead.firstName} ${lead.lastName}`,
        message: `${lead.company || 'This lead'} replied to your outreach.`,
        href: '/replies',
        dedupeKey: `reply:${lead.id}:${lead.repliedAt}`,
      })
      return ok(lead)
    }

    if (action === 'mark-handled' && method === 'POST') {
      // Deliberately narrow: this records that a person reviewed the reply.
      // It sends nothing, changes no qualification, deletes no history and
      // never restarts a sequence.
      lead.replyHandled = true
      for (const reply of db.replies.filter((r) => r.leadId === lead.id)) {
        reply.handled = true
      }
      lead.updatedAt = nowIso()
      return ok(lead)
    }

    if (action === 'reopen' && method === 'POST') {
      lead.replyHandled = false
      lead.updatedAt = nowIso()
      return ok(lead)
    }

    // Qualification is stored separately from the pipeline stage, so assessing
    // a reply never silently moves the lead to MEETING or CLOSED.
    if (action === 'qualification' && method === 'PATCH') {
      const value = str(rec, 'qualification')
      if (!value || !LEAD_QUALIFICATIONS.includes(value as LeadQualification)) {
        return fail('qualification must be NOT_ASSESSED, QUALIFIED or NOT_QUALIFIED', 400)
      }
      lead.qualification = value
      lead.updatedAt = nowIso()
      logActivity(
        'LEAD_QUALIFIED',
        `Set ${lead.firstName} ${lead.lastName} to ${QUALIFICATION_META[value as LeadQualification].label}`,
      )
      return ok(lead)
    }

    // A reply somebody received out of band. Recorded as a manual entry so it
    // is never confused with provider-confirmed inbound mail.
    if (action === 'external-reply' && method === 'POST') {
      const bodyText = str(rec, 'bodyText')
      if (!bodyText || !bodyText.trim()) return fail('bodyText is required', 400)

      // Anchor it to a real email we sent, so ownership stays exact.
      const original = db.emails.find(
        (e) => e.leadId === lead.id && e.ownerId === lead.ownerId,
      )

      const replyId = nextId('rpl')
      db.replies.unshift({
        id: replyId,
        leadId: lead.id,
        fromEmail: lead.email,
        subject: str(rec, 'subject') ?? `Re: ${original?.subject ?? 'your message'}`,
        bodyText: bodyText.trim(),
        receivedAt: str(rec, 'receivedAt') ?? nowIso(),
        createdAt: nowIso(),
        emailLogId: original?.id ?? '',
        providerMessageId: original?.providerMessageId ?? '',
        source: 'MANUAL',
        recordedByUserId: me.id,
        recordedByName: me.name,
        handled: false,
      })

      // A recorded reply stops cold outreach exactly as a real one would.
      lead.repliedAt = nowIso()
      lead.replyHandled = false
      lead.stage = 'REPLIED'
      lead.updatedAt = nowIso()
      const stopped = stopSequencesForLead(lead.id, 'LEAD_REPLIED')

      logActivity(
        'EXTERNAL_REPLY',
        `${me.name} recorded an external reply from ${lead.firstName} ${lead.lastName}`,
      )
      notifyOwnerAndAdmins({
        brandId: lead.brandId,
        userId: lead.ownerId,
        type: 'EXTERNAL_REPLY_RECORDED',
        title: 'External reply recorded',
        message: `${me.name} recorded a reply from ${lead.firstName} ${lead.lastName}. It was not confirmed by the email provider.`,
        href: '/replies',
        dedupeKey: `external-reply:${replyId}`,
      })
      if (stopped > 0) {
        notifyOwnerAndAdmins({
          brandId: lead.brandId,
          userId: lead.ownerId,
          type: 'SEQUENCE_STOPPED_BY_REPLY',
          title: 'Sequence stopped after reply',
          message: `${stopped} remaining step${stopped === 1 ? '' : 's'} for ${lead.firstName} ${lead.lastName} will not be sent.`,
          href: `/leads/${lead.id}`,
          dedupeKey: `seq-stopped:${lead.id}:${lead.repliedAt}`,
        })
      }
      return ok(lead, 201)
    }

    if (action === 'replies' && method === 'GET') {
      // findOwned above enforces USER ownership and ADMIN workspace access.
      const owner = db.users.find((u) => u.id === lead.ownerId)
      return ok(
        db.replies
          .filter((r) => r.leadId === lead.id)
          .map((r) => ({
            ...r,
            respondedToUserId: lead.ownerId,
            respondedToUserName: owner?.name ?? 'Unknown',
          })),
      )
    }

    if (action === 'send' && method === 'POST') {
      // A one-off message goes through the same gates as an automated step:
      // suppression, sender assignment, activity, and the shared daily counter.
      if (lead.unsubscribed) return fail('This lead has unsubscribed.', 422)
      if (mockAddressSuppressed(lead.workspaceId, lead.email)) return fail('This address is suppressed in this workspace.', 422)
      const err = missing(rec, ['senderAccountId', 'subject', 'body'])
      if (err) return fail(err, 400)

      // The message represents the lead owner's outreach, whoever is typing it,
      // so eligibility is judged against the owner — not the acting admin.
      const owner = db.users.find((u) => u.id === lead.ownerId)
      if (!owner) return fail('This lead has no owner.', 422)

      const senderId = str(rec, 'senderAccountId') as string
      const sender = db.senderAccounts.find((x) => x.id === senderId)
      if (!sender) return notFound('Sender account')
      if (sender.ownerId !== lead.ownerId) {
        return fail(
          'That sender account is not assigned to this lead’s owner. Choose one of their senders.',
          403,
        )
      }
      if (!sender.isActive) {
        return fail(`“${sender.name}” is inactive. Ask an admin to activate it.`, 422)
      }
      if (successCount(lead.ownerId, sender.id) >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        return fail(
          `“${sender.name}” has already reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today. Choose another sender assigned to this user, or wait for the daily reset.`,
          422,
        )
      }

      // Never let a one-off quietly overlap a running sequence.
      const active = activeSequenceFor(lead.id)
      if (active && !bool(rec, 'pauseSequence')) {
        return fail(
          `“${active.name}” is still sending to this lead. Pause that sequence first, or confirm pausing it, so the lead does not receive both.`,
          409,
        )
      }
      if (active && bool(rec, 'pauseSequence')) {
        active.state = 'PAUSED_BY_USER'
        active.pausedReason = 'BATCH_PAUSED_BY_USER'
        active.updatedAt = nowIso()
      }

      if (wantsServerError(rec)) {
        notify({
          brandId: lead.brandId,
          userId: lead.ownerId,
          type: 'EMAIL_FAILED',
          title: 'Email failed to send',
          message: `The simulated provider rejected the message to ${lead.email}.`,
          href: `/leads/${lead.id}`,
          dedupeKey: `failed:${lead.id}:${nowIso()}`,
        })
        // A rejected attempt must not consume the daily allowance.
        return fail('Email provider rejected the message', 500)
      }

      // Simulated only — no provider is contacted and no message leaves the app.
      const emailId = nextId('eml')
      const log: EmailLog = {
        brandId: lead.brandId,
        id: emailId,
        to: lead.email,
        subject: str(rec, 'subject') as string,
        body: str(rec, 'body') as string,
        status: 'SENT',
        leadId: lead.id,
        senderAccountId: sender.id,
        // Attribution: the outreach belongs to the owner, and we keep a record
        // of the admin who actually pressed send.
        sentById: lead.ownerId,
        ownerId: lead.ownerId,
        actingUserId: me.id,
        source: 'MANUAL',
        providerMessageId: `mock-${emailId}@example.invalid`,
        sentBy: { name: owner.name },
        createdAt: nowIso(),
      }
      db.emails.unshift(log)
      incrementSenderSuccess(lead.ownerId, sender.id)

      if (lead.stage === 'NEW') lead.stage = 'CONTACTED'
      lead.emailStatus = 'SENT'
      lead.updatedAt = nowIso()
      logActivity(
        'EMAIL_SENT',
        me.id === lead.ownerId
          ? `Sent "${log.subject}" to ${lead.firstName} ${lead.lastName}`
          : `${me.name} sent "${log.subject}" to ${lead.firstName} ${lead.lastName} for ${owner.name}`,
      )
      return ok({
        emailLogId: log.id,
        messageId: log.providerMessageId,
        provider: 'mock',
        sequencePaused: Boolean(active && bool(rec, 'pauseSequence')),
      })
    }
  }

  return null
}

/**
 * The batch, if any, still working through its sequence for this lead.
 * Used to stop a one-off email quietly overlapping automated outreach.
 */
function activeSequenceFor(leadId: string) {
  const db = getDb()
  const live: string[] = ['SCHEDULED', 'SENDING', 'APPROVED']
  return db.batches.find(
    (b) =>
      live.includes(b.state) &&
      db.batchRecipients.some(
        (r) => r.batchId === b.id && r.leadId === leadId && !isRecipientComplete(r),
      ),
  )
}

/**
 * Stops every unsent step for a lead across all batches.
 *
 * Sent history is left untouched — only pending work is cancelled.
 */
function stopSequencesForLead(leadId: string, reason: StopReason): number {
  const db = getDb()
  let stopped = 0
  for (const recipient of db.batchRecipients.filter((r) => r.leadId === leadId)) {
    stopped += stopRemainingSteps(recipient, reason)
  }
  return stopped
}

function makeLead(rec: Record<string, unknown>): Lead {
  const now = nowIso()
  const named = str(rec, 'name') !== undefined ? splitLeadName(str(rec, 'name')) : null
  return {
    id: nextId('lead'),
    firstName: named ? named.firstName : str(rec, 'firstName') ?? '',
    lastName: named ? named.lastName : str(rec, 'lastName') ?? '',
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
  const name = str(rec, 'name')
  if (name !== undefined) Object.assign(lead, splitLeadName(name))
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
    const rows = visibleTo(db.campaigns, (c) => c.ownerId)
    return ok(paginate(rows, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/campaigns' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const err = missing(rec, ['name', 'subject', 'body', 'fromEmail'])
    if (err) return fail(err, 400)
    const now = nowIso()
    const campaign: Campaign = {
      brandId: str(rec, 'brandId'),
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
    const owned = findOwned(db.campaigns, detail[1] as string, (c) => c.id, (c) => c.ownerId)
    if ('error' in owned) return owned.error
    const campaign = owned.record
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
    const ownedCampaign = findOwned(db.campaigns, status[1] as string, (c) => c.id, (c) => c.ownerId)
    if ('error' in ownedCampaign) return ownedCampaign.error
    const campaign = ownedCampaign.record
    const next = str(rec, 'status')
    if (!next) return fail('status is required', 400)
    campaign.status = next
    campaign.updatedAt = nowIso()
    logActivity('CAMPAIGN_STATUS', `Set campaign "${campaign.name}" to ${next}`)
    return ok(campaign)
  }

  const approve = /^\/api\/campaigns\/([^/]+)\/approve$/.exec(path)
  if (approve && method === 'POST') {
    const campaign = db.campaigns.find((c) => c.id === approve[1])
    if (!campaign) return notFound('Campaign')
    if (!campaign.subject.trim() || !campaign.body.trim()) {
      return fail('Add a subject and body before approving.', 422)
    }
    if (!campaign.senderAccountId) {
      return fail('Assign a sender account before approving.', 422)
    }
    // Approving records review; it never sends anything.
    campaign.approvedAt = nowIso()
    campaign.approvedById = getCurrentUser()?.id ?? null
    campaign.approvedSnapshot = mockCampaignSnapshot(campaign)
    campaign.needsReapproval = false
    campaign.updatedAt = nowIso()
    return ok({ id: campaign.id, approved: true })
  }

  const send = /^\/api\/campaigns\/([^/]+)\/send$/.exec(path)
  if (send && method === 'POST') {
    const ownedCampaign = findOwned(db.campaigns, send[1] as string, (c) => c.id, (c) => c.ownerId)
    if ('error' in ownedCampaign) return ownedCampaign.error
    const campaign = ownedCampaign.record
    if (!campaign.senderAccountId) return fail('Select a sender account before sending', 400)
    if (campaign.status !== 'ACTIVE' || !campaign.approvedAt || campaign.approvedSnapshot !== mockCampaignSnapshot(campaign)) return fail('Campaign requires current approval and activation', 409)
    const sender = db.senderAccounts.find(s => s.id === campaign.senderAccountId && s.brandId === campaign.brandId && s.ownerId === campaign.ownerId && s.isActive)
    if (!sender) return notFound('Sender account')
    // Simulated dispatch: rows are written locally, nothing is transmitted.
    const rows = db.campaignLeads.filter((cl) => cl.campaignId === campaign.id && cl.status === 'PENDING')
    let sent = 0
    let skipped = 0
    for (const row of rows) {
      const lead = findLead(row.leadId)
      if (!lead || lead.brandId !== campaign.brandId || lead.ownerId !== campaign.ownerId || mockAddressSuppressed(lead.workspaceId, lead.email)) { skipped += 1; continue }
      row.status = 'SENT'
      row.sentAt = nowIso()
      db.emails.unshift({
        brandId: lead.brandId,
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
    const ownedCampaign = findOwned(db.campaigns, addLead[1] as string, (c) => c.id, (c) => c.ownerId)
    if ('error' in ownedCampaign) return ownedCampaign.error
    const campaign = ownedCampaign.record
    const leadId = str(rec, 'leadId')
    if (!leadId) return fail('leadId is required', 400)
    const lead = findLead(leadId)
    if (!lead) return notFound('Lead')
    if (db.campaignLeads.some((cl) => cl.campaignId === campaign.id && cl.leadId === leadId)) {
      return fail('Lead is already in this campaign', 409)
    }
    if (lead.ownerId !== campaign.ownerId || lead.brandId !== campaign.brandId) return notFound('Lead')
    campaign.approvedAt = null
    campaign.approvedById = null
    campaign.approvedSnapshot = null
    const row = { id: nextId('cl'), brandId: campaign.brandId, campaignId: campaign.id, leadId, status: 'PENDING', sentAt: null }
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
    const rows = visibleTo(db.templates, (t) => t.ownerId)
    return ok(paginate(rows, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/templates' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    // Mirrors the real API: name is optional and defaults to the subject.
    const err = missing(rec, ['subject', 'body'])
    if (err) return fail(err, 400)
    const now = nowIso()
    const template: Template = {
      brandId: str(rec, 'brandId'),
      id: nextId('tpl'),
      name: str(rec, 'name')?.trim() || templateNameFromSubject(str(rec, 'subject') as string),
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
    const owned = findOwned(db.templates, detail[1] as string, (t) => t.id, (t) => t.ownerId)
    if ('error' in owned) return owned.error
    const template = owned.record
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
    // Members see only senders assigned to them; they may never send from
    // another user's sender, so they are not shown one.
    const rows = visibleTo(db.senderAccounts, (a) => a.ownerId)
    return ok(paginate(rows, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/sender-accounts' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    // The display name is optional here too: without one the sender goes out
    // as the bare address.
    const err = missing(rec, ['email'])
    if (err) return fail(err, 400)
    const email = str(rec, 'email') as string
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address', 400)
    if (db.senderAccounts.some((a) => a.email.toLowerCase() === email.toLowerCase())) {
      return fail('That sender address is already configured', 409)
    }
    const now = nowIso()
    const account: SenderAccount = {
      brandId: str(rec, 'brandId'),
      id: nextId('snd'),
      email,
      name: (str(rec, 'name') as string | undefined) ?? '',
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
    const owned = findOwned(db.senderAccounts, verify[1] as string, (a) => a.id, (a) => a.ownerId)
    if ('error' in owned) return owned.error
    const account = owned.record
    // No provider call — the result is fabricated locally.
    account.warmupStatus = account.warmupStatus === 'COLD' ? 'WARMING' : account.warmupStatus
    account.updatedAt = nowIso()
    logActivity('SENDER_VERIFIED', `Verified sender account ${account.email}`)
    return ok({ ok: true, message: 'Sender verified (simulated — no provider contacted)' })
  }

  const warmup = /^\/api\/sender-accounts\/([^/]+)\/warmup$/.exec(path)
  if (warmup && method === 'PATCH') {
    const owned = findOwned(db.senderAccounts, warmup[1] as string, (a) => a.id, (a) => a.ownerId)
    if ('error' in owned) return owned.error
    const account = owned.record
    const status = str(rec, 'status')
    if (!status) return fail('status is required', 400)
    account.warmupStatus = status
    account.updatedAt = nowIso()
    return ok(account)
  }

  const detail = /^\/api\/sender-accounts\/([^/]+)$/.exec(path)
  if (detail) {
    const owned = findOwned(db.senderAccounts, detail[1] as string, (a) => a.id, (a) => a.ownerId)
    if ('error' in owned) return owned.error
    const account = owned.record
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

  /**
   * Automatic email steps, derived from batch sequences.
   *
   * Deliberately a different resource from /api/followups: these are emails a
   * sequence will send, not tasks a person completes. Nothing here is
   * "markable as done".
   */
  if (path === '/api/followups/automated' && method === 'GET') {
    const myBatches = visibleTo(db.batches, (b) => b.ownerId)
    const byId = new Map(myBatches.map((b) => [b.id, b]))
    const senders = new Map(db.senderAccounts.map((x) => [x.id, x]))

    const rows: unknown[] = []
    for (const recipient of db.batchRecipients) {
      const batch = byId.get(recipient.batchId)
      if (!batch) continue
      for (const step of recipient.steps) {
        const content = batch.steps.find((x) => x.stepNumber === step.stepNumber)
        const sender = batch.senderAccountId ? senders.get(batch.senderAccountId) : undefined
        rows.push({
          id: `${recipient.id}:${step.stepNumber}`,
          batchId: batch.id,
          batchName: batch.name,
          batchState: batch.state,
          leadId: recipient.leadId,
          leadName: recipient.leadName,
          leadEmail: recipient.leadEmail,
          leadCompany: recipient.leadCompany,
          stepNumber: step.stepNumber,
          totalSteps: batch.steps.length,
          subject: content?.subject ?? '',
          bodyPreview: (content?.body ?? '').slice(0, 160),
          templateId: content?.templateId ?? null,
          senderName: sender?.name ?? null,
          senderEmail: sender?.email ?? null,
          state: step.state,
          stopReason: step.stopReason,
          // Step 1 is governed by the batch schedule until it is approved.
          plannedAt: step.dueAt ?? (step.stepNumber === 1 ? batch.scheduledAt : null),
          sentAt: step.sentAt,
          timezone: db.workspace.timezone,
          ownerId: batch.ownerId,
        })
      }
    }

    const state = params.get('state')
    const filtered = state ? rows.filter((r) => (r as { state: string }).state === state) : rows
    return ok(paginate(filtered, intParam(params, 'page', 1), intParam(params, 'limit', 100)))
  }

  if (path === '/api/followups' && method === 'GET') {
    const wantDone = params.get('done') === 'true'
    const rows = visibleTo(db.followUps, (f) => f.userId)
    return ok(rows.filter((f) => f.done === wantDone))
  }

  if (path === '/api/followups' && method === 'POST') {
    const err = missing(rec, ['leadId', 'scheduledAt'])
    if (err) return fail(err, 400)
    const lead = findLead(str(rec, 'leadId') as string)
    if (!lead) return notFound('Lead')
    const followUp: FollowUp = {
      brandId: lead.brandId,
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
    const owned = findOwned(db.followUps, done[1] as string, (f) => f.id, (f) => f.userId)
    if ('error' in owned) return owned.error
    const followUp = owned.record
    followUp.done = true
    followUp.completedAt = nowIso()
    logActivity('FOLLOWUP_COMPLETED', `Completed follow-up for ${followUp.lead.firstName} ${followUp.lead.lastName}`)
    return ok(followUp)
  }

  const detail = /^\/api\/followups\/([^/]+)$/.exec(path)
  if (detail) {
    const owned = findOwned(db.followUps, detail[1] as string, (f) => f.id, (f) => f.userId)
    if ('error' in owned) return owned.error
    const followUp = owned.record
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
  const me = getCurrentUser()
  if (!me) return unauthorized()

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
    // Only members of the caller's own workspace.
    const colleagues = workspaceMemberIds(me.workspaceId)
    return ok(db.users.filter((u) => colleagues.has(u.id)).map((u): WorkspaceMember => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      workspaceId: u.workspaceId,
      defaultSenderAccountId: u.defaultSenderAccountId,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    })))
  }

  // Admin assigns or changes a member's default sender. Historical email
  // attribution is never rewritten by this.
  const memberSender = /^\/api\/workspace\/members\/([^/]+)\/sender$/.exec(path)
  if (memberSender && method === 'PATCH') {
    if (!isAdmin()) return forbidden()
    const member = db.users.find(
      (u) => u.id === memberSender[1] && u.workspaceId === me.workspaceId,
    )
    if (!member) return notFound('Member')

    const senderAccountId = str(rec, 'senderAccountId')
    if (senderAccountId === undefined) return fail('senderAccountId is required', 400)

    if (senderAccountId === '') {
      member.defaultSenderAccountId = null
      member.updatedAt = nowIso()
      return ok(member)
    }

    const sender = db.senderAccounts.find((a) => a.id === senderAccountId)
    if (!sender) return notFound('Sender account')

    // Assigning also transfers the sender to that member, since only its
    // assigned user may ever send through it.
    sender.ownerId = member.id
    sender.updatedAt = nowIso()
    member.defaultSenderAccountId = sender.id
    member.updatedAt = nowIso()

    notify({
      brandId: sender.brandId,
      userId: member.id,
      type: 'SENDER_CHANGED',
      title: 'Default sender updated',
      message: `An admin set your default sender to ${sender.name} (${sender.email}).`,
      href: '/sender-accounts',
      dedupeKey: `default-sender:${member.id}:${sender.id}:${nowIso()}`,
    })

    logActivity('SENDER_ASSIGNED', `Assigned ${sender.email} to ${member.name}`)
    return ok(member)
  }

  // The senders a given member may use — drives the batch sender picker.
  const memberSenders = /^\/api\/workspace\/members\/([^/]+)\/senders$/.exec(path)
  if (memberSenders && method === 'GET') {
    const memberId = memberSenders[1] as string
    if (!isAdmin() && memberId !== me.id) return forbidden()
    if (!db.users.some((u) => u.id === memberId && u.workspaceId === me.workspaceId)) {
      return notFound('Member')
    }
    // Same envelope as the real route: `{ items, defaultSenderAccountId }`.
    // It used to return a bare array, so every test passed against a shape
    // production never sends — which is precisely how the Send dialog shipped
    // with a `.filter` on an object.
    const rows = sendersFor(memberId)
    const member = db.users.find((u) => u.id === memberId)
    return ok({
      items: rows,
      defaultSenderAccountId:
        member && rows.some((r) => r.id === member.defaultSenderAccountId)
          ? member.defaultSenderAccountId
          : null,
    })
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
    const brandIds = Array.isArray(rec['brandIds']) ? rec['brandIds'] : []
    if (new Set(brandIds).size !== brandIds.length || (role === 'USER' && !brandIds.length) || brandIds.some(id => typeof id !== 'string' || !mockBrandAccess(id, true))) return fail('Select unique active brands in this workspace', 400)
    // The submitted password is validated for shape and then discarded — mock
    // mode never stores or echoes it.
    const user: MockUser = {
      id: nextId('usr'),
      name: str(rec, 'name') as string,
      email,
      role,
      emailVerified: false,
      // An admin must assign a sender before this member can approve a batch.
      defaultSenderAccountId: null,
      workspaceId: WORKSPACE_ID,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    user.brandIds = brandIds.filter((id): id is string => typeof id === 'string')
    db.users.push(user)
    db.brandMemberships.push(...user.brandIds.map(brandId => ({ brandId, userId: user.id, workspaceId: me.workspaceId })))
    logActivity('MEMBER_INVITED', `Invited ${user.email} as ${role}`)
    return ok(user, 201)
  }

  const member = /^\/api\/workspace\/members\/([^/]+)$/.exec(path)
  if (member && method === 'DELETE') {
    if (!isAdmin()) return forbidden()
    const id = member[1] as string
    if (id === me.id) return fail('You cannot remove yourself', 400)
    if (!db.users.some((u) => u.id === id && u.workspaceId === me.workspaceId)) {
      return notFound('Member')
    }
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
    const rows = visibleTo(db.activity, a => a.userId)
    return ok(rows.slice(0, limit))
  }

  // Admin-only list of sends awaiting reconciliation. Mock mode has no
  // uncertain outcomes to show — the simulated provider always answers — so
  // this returns an empty page rather than inventing ambiguous attempts.
  if (path === '/api/emails/uncertain' && method === 'GET') {
    if (!isAdmin()) return forbidden()
    const page = intParam(params, 'page', 1)
    const limit = intParam(params, 'limit', 20)
    return ok({ items: [], pagination: { page, limit, total: 0, totalPages: 1 } })
  }

  if (path === '/api/emails' && method === 'GET') {
    const limit = intParam(params, 'limit', 200)
    const leadId = params.get('leadId')
    const sentById = params.get('sentById')
    // Ownership follows the lead the mail was sent for.
    let items: EmailLog[] = visibleTo(db.emails, (e) => e.ownerId ?? e.sentById)
    if (leadId) items = items.filter((e) => e.leadId === leadId)
    if (sentById) {
      if (!isAdmin() && sentById !== getCurrentUser()?.id) return forbidden()
      items = items.filter((e) => e.sentById === sentById)
    }
    const batchId = params.get('batchId')
    if (batchId) items = items.filter((e) => e.batchId === batchId)
    const campaignId = params.get('campaignId')
    if (campaignId) items = items.filter((e) => e.campaignId === campaignId)
    return ok({ items: items.slice(0, limit), pagination: { page: 1, limit } })
  }

  const emailDetail = /^\/api\/emails\/([^/]+)$/.exec(path)
  if (emailDetail && method === 'GET') {
    const email = visibleTo(db.emails, (e) => e.ownerId ?? e.sentById).find(
      (e) => e.id === emailDetail[1],
    )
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

  const rec = asRecord(body)
  if (upper === 'POST' && ['/api/leads', '/api/campaigns', '/api/templates', '/api/sender-accounts', '/api/batches'].includes(path)) {
    const brandId = str(rec, 'brandId')
    if (!brandId) return fail('Select a brand', 400)
    if (!mockBrandAccess(brandId, true)) return notFound('Brand')
    const references = [
      [str(rec, 'senderAccountId'), getDb().senderAccounts],
      [str(rec, 'templateId'), getDb().templates],
    ] as const
    for (const [id, rows] of references) if (id && !rows.some(row => row.id === id && row.brandId === brandId)) return notFound('Brand resource')
    if (Array.isArray(rec['leadIds']) && rec['leadIds'].some(id => !getDb().leads.some(lead => lead.id === id && lead.brandId === brandId))) return notFound('Lead')
  }
  const entity = /^\/api\/(leads|campaigns|batches|templates|sender-accounts|followups)\/([^/]+)/.exec(path)
  const db = getDb()
  const groups = { leads: db.leads, campaigns: db.campaigns, batches: db.batches, templates: db.templates, 'sender-accounts': db.senderAccounts, followups: db.followUps }
  const records = entity ? groups[entity[1] as keyof typeof groups] : undefined
  const resource = records?.find(row => row.id === entity?.[2])
  if (resource) {
    if (!mockBrandRecordVisible(resource)) return notFound('Record')
    const ownerId = 'ownerId' in resource ? resource.ownerId : 'userId' in resource ? resource.userId : undefined
    if (!isAdmin() && ownerId !== getCurrentUser()?.id) return notFound('Record')
    if (str(rec, 'brandId') && str(rec, 'brandId') !== resource.brandId) return fail('Brand cannot be changed', 409)
    if (upper === 'POST' && !mockBrandAccess(resource.brandId, true)) return fail('Brand is archived', 409)
    for (const [key, rows] of [['senderAccountId', db.senderAccounts], ['templateId', db.templates], ['leadId', db.leads]] as const) {
      const id = str(rec, key)
      if (id && !rows.some(row => row.id === id && row.brandId === resource.brandId)) return notFound('Brand resource')
    }
    if (Array.isArray(rec['leadIds']) && rec['leadIds'].some(id => !db.leads.some(lead => lead.id === id && lead.brandId === resource.brandId))) return notFound('Lead')
  }
  return withMockBrandScope(params.get('brandId'), () => (
    handleBrands(upper, path, params, body) ??
    handleLeadImport(upper, path, body) ??
    handleDevClock(upper, path, params) ??
    handleBatches(upper, path, params, body) ??
    handleNotifications(upper, path, params) ??
    handlePerformance(upper, path, params) ??
    handleLeads(upper, path, params, body) ??
    handleCampaigns(upper, path, params, body) ??
    handleTemplates(upper, path, params, body) ??
    handleSenderAccounts(upper, path, params, body) ??
    handleFollowUps(upper, path, params, body) ??
    handleWorkspace(upper, path, body) ??
    handleMisc(upper, path, params) ??
    fail(`No mock handler for ${upper} ${path}`, 404)
  ))
}

function mockCampaignSnapshot(campaign: Campaign): string {
  return JSON.stringify([campaign.brandId, campaign.subject, campaign.body, campaign.senderAccountId, campaign.templateId,
    campaign.fromEmail, campaign.dailyLimit, campaign.followUpDays])
}
