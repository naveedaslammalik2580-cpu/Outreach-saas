import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { suppressAddress, resolveWorkspacesForEmail } from '@/lib/email/suppression'
import { verifyResendWebhook } from '@/lib/email/inbound/verifyResend'
import { markEmailOpenedByProviderMessageId } from '@/lib/db/emails'
import { prisma } from '@/lib/db/client'
import {
  softBounceShouldSuppress,
  SOFT_BOUNCE_WINDOW_DAYS,
} from '@/lib/server/replyGuards'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { getClientIp } from '@/lib/api/request'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'

// ─── Signature verification ───────────────────────────────────────────────────

function verifyBrevoSignature(request: NextRequest): boolean {
  const secret = process.env.BREVO_WEBHOOK_SECRET
  if (!secret) {
    if (process.env.NODE_ENV !== 'development') {
      captureServerMessage('No BREVO_WEBHOOK_SECRET configured in production — rejecting request', { area: 'webhook/email:verify', provider: 'brevo' })
      return false
    }
    return true // development only
  }
  const provided =
    request.headers.get('X-Brevo-Webhook-Secret') ??
    request.nextUrl.searchParams.get('token')
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(secret)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

// ─── Payload parsing ──────────────────────────────────────────────────────────

type SuppressReason = 'bounce' | 'complaint'

type EventKind = 'delivered' | 'opened' | 'clicked' | 'bounced' | 'complained'

interface ParsedEvent {
  email: string
  kind: EventKind
  reason: SuppressReason
  isSoft: boolean
  rawEventType: string
  providerMessageId: string | null
  occurredAt: Date
}

function eventDate(value: unknown): Date {
  if (typeof value === 'number' && value > 0) {
    // Brevo sends epoch seconds; tolerate milliseconds too.
    return new Date(value < 10_000_000_000 ? value * 1000 : value)
  }
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

function parseBrevoPayload(payload: unknown): ParsedEvent | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Record<string, unknown>

  const eventType = typeof p.event === 'string' ? p.event : ''
  const email = typeof p.email === 'string' ? p.email.toLowerCase().trim() : ''
  if (!email) return null
  const mid = p['message-id']
  const base = {
    email,
    rawEventType: eventType,
    providerMessageId: typeof mid === 'string' ? mid : null,
    occurredAt: eventDate(p.ts_event ?? p.ts ?? p.date),
  }

  if (eventType === 'hard_bounce' || eventType === 'invalid_email') {
    return { ...base, kind: 'bounced', reason: 'bounce', isSoft: false }
  }
  if (eventType === 'soft_bounce' || eventType === 'blocked') {
    return { ...base, kind: 'bounced', reason: 'bounce', isSoft: true }
  }
  if (eventType === 'spam') {
    return { ...base, kind: 'complained', reason: 'complaint', isSoft: false }
  }
  if (eventType === 'delivered') {
    return { ...base, kind: 'delivered', reason: 'bounce', isSoft: false }
  }
  if (eventType === 'click' || eventType === 'unique_click') {
    return { ...base, kind: 'clicked', reason: 'bounce', isSoft: false }
  }

  return null
}

function parseResendPayload(payload: unknown): ParsedEvent | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Record<string, unknown>

  const type = typeof p.type === 'string' ? p.type : ''
  const data = p.data && typeof p.data === 'object' ? (p.data as Record<string, unknown>) : {}

  // Resend embeds the recipient in data.to (array) or data.email_id fallback
  const toField = Array.isArray(data.to) ? data.to[0] : data.to
  const email = typeof toField === 'string' ? toField.toLowerCase().trim() : ''
  if (!email) return null
  const base = {
    email,
    rawEventType: type,
    providerMessageId: typeof data.email_id === 'string' ? data.email_id : null,
    occurredAt: eventDate(p.created_at),
  }

  if (type === 'email.bounced') {
    const bounce = data.bounce && typeof data.bounce === 'object'
      ? (data.bounce as Record<string, unknown>)
      : {}
    const isSoft = bounce.status !== 'hard' && bounce.type !== 'permanent'
    return { ...base, kind: 'bounced', reason: 'bounce', isSoft }
  }
  if (type === 'email.complained') {
    return { ...base, kind: 'complained', reason: 'complaint', isSoft: false }
  }
  if (type === 'email.delivered') {
    return { ...base, kind: 'delivered', reason: 'bounce', isSoft: false }
  }
  if (type === 'email.clicked') {
    return { ...base, kind: 'clicked', reason: 'bounce', isSoft: false }
  }

  return null
}

async function handleOpenEvent(provider: string | null, payload: unknown): Promise<boolean> {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  let providerMessageId: string | null = null

  if (provider === 'resend') {
    if (p.type !== 'email.opened') return false
    const data = p.data && typeof p.data === 'object' ? (p.data as Record<string, unknown>) : {}
    providerMessageId = typeof data.email_id === 'string' ? data.email_id : null
  } else if (provider === 'brevo') {
    const event = typeof p.event === 'string' ? p.event : ''
    if (event !== 'opened' && event !== 'unique_opened') return false
    const mid = p['message-id']
    providerMessageId = typeof mid === 'string' ? mid : null
  } else {
    return false
  }

  if (providerMessageId) {
    await markEmailOpenedByProviderMessageId(providerMessageId)
  } else {
    console.warn('[webhook/email] open event with no provider message id', provider)
  }
  return true
}

// ─── EmailLog state transitions (finding #46) ────────────────────────────────
//
// Metrics derive delivered/opened/clicked/bounced from EmailLog timestamps,
// so a provider event that never reaches the log silently understates
// bounces and overstates delivery. Every transition below is idempotent:
// timestamps are only set when still null, status never moves backwards
// (REPLIED/CLICKED are not overwritten by a late delivered/opened event),
// and a redelivered event therefore changes nothing the second time.
// Campaign counters need no separate update — they are aggregated from
// these same rows.

type MatchedLog = { id: string; leadId: string; workspaceId: string | null; bouncedAt: Date | null }

async function findLogByProviderMessageId(
  provider: string,
  providerMessageId: string | null,
): Promise<MatchedLog | null> {
  if (!providerMessageId) return null
  const bare = providerMessageId.replace(/^<|>$/g, '')
  const rows = await prisma.emailLog.findMany({
    where: { providerMessageId: { in: [providerMessageId, bare, `<${bare}>`] } },
    select: { id: true, leadId: true, workspaceId: true, bouncedAt: true },
    take: 2,
  })
  if (rows.length > 1) {
    // providerMessageId is not unique; never guess which message an event
    // belongs to.
    console.warn('[webhook/email] ambiguous provider message id, log not updated', { provider })
    return null
  }
  return rows[0] ?? null
}

async function applyEventToEmailLog(
  provider: string,
  parsed: ParsedEvent,
): Promise<MatchedLog | null> {
  const log = await findLogByProviderMessageId(provider, parsed.providerMessageId)
  if (!log) return null
  const at = parsed.occurredAt

  if (parsed.kind === 'delivered') {
    // No deliveredAt column exists; delivery is represented by clearing a
    // soft-bounce mark that predates this event (provider retry succeeded)
    // and by confirming acceptance. A bounce recorded after delivery stands.
    await prisma.emailLog.updateMany({
      where: { id: log.id, bouncedAt: { lt: at } },
      data: { bouncedAt: null },
    })
    await prisma.emailLog.updateMany({
      where: { id: log.id, status: 'SCHEDULED' },
      data: { status: 'SENT', outcome: 'ACCEPTED' },
    })
  } else if (parsed.kind === 'clicked') {
    await prisma.emailLog.updateMany({
      where: { id: log.id, clickedAt: null },
      data: { clickedAt: at },
    })
    await prisma.emailLog.updateMany({
      where: { id: log.id, openedAt: null },
      data: { openedAt: at },
    })
    await prisma.emailLog.updateMany({
      where: { id: log.id, status: { in: ['SENT', 'OPENED'] } },
      data: { status: 'CLICKED' },
    })
  } else if (parsed.kind === 'bounced' || parsed.kind === 'complained') {
    // Complaints share bouncedAt: there is no complainedAt column, and a
    // complained message must leave the delivered set. Status BOUNCED only
    // for an actual bounce, and never over REPLIED/CLICKED history.
    await prisma.emailLog.updateMany({
      where: { id: log.id, bouncedAt: null },
      data: { bouncedAt: at },
    })
    if (parsed.kind === 'bounced') {
      await prisma.emailLog.updateMany({
        where: { id: log.id, status: { in: ['SCHEDULED', 'SENT', 'OPENED'] } },
        data: { status: 'BOUNCED' },
      })
    }
  }
  return log
}

/**
 * Soft bounces: suppress only after repeated distinct bounced messages to
 * the same lead. Counting EmailLog rows (not events) keeps redeliveries
 * from inflating the count.
 */
async function maybeSuppressRepeatedSoftBounce(
  log: MatchedLog | null,
  email: string,
): Promise<boolean> {
  if (!log?.workspaceId) return false
  const since = new Date(Date.now() - SOFT_BOUNCE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const distinctBounced = await prisma.emailLog.count({
    where: { leadId: log.leadId, bouncedAt: { gte: since } },
  })
  if (!softBounceShouldSuppress(distinctBounced)) return false
  await suppressAddress(email, 'bounce', log.workspaceId)
  console.info('[webhook/email] repeated soft bounces — address suppressed', {
    workspaceId: log.workspaceId,
    distinctBounced,
  })
  return true
}

// ─── Route handler ────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  // H-14: rate-limit per IP to prevent webhook endpoint abuse.
  // Legitimate providers send one event per delivery; burst throttling protects the DB.
  const ip = getClientIp(request)
  const rl = await consumeRateLimit('webhook', ip)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const provider = request.nextUrl.searchParams.get('provider')

  // Always read raw body first — needed for Resend signature verification
  let rawBody: string
  try {
    rawBody = await request.text()
  } catch {
    return NextResponse.json({ error: 'Cannot read body' }, { status: 400 })
  }

  // ── Signature verification ────────────────────────────────────────────────
  if (provider === 'resend') {
    if (!verifyResendWebhook(request, rawBody, process.env.RESEND_WEBHOOK_SECRET)) {
      console.warn('[webhook/email] Resend signature verification failed')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  } else if (provider === 'brevo') {
    if (!verifyBrevoSignature(request)) {
      console.warn('[webhook/email] Brevo signature verification failed')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  } else {
    console.warn('[webhook/email] Unknown provider:', provider)
    return NextResponse.json({ error: 'Unknown provider' }, { status: 400 })
  }

  // ── Parse payload — treat as untrusted; only read email + event type ──────
  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    console.warn('[webhook/email] Invalid JSON from', provider)
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Open tracking (both providers) — handle and return before bounce parsing
  if (await handleOpenEvent(provider, payload)) {
    return NextResponse.json({ ok: true, opened: true })
  }

  const parsed =
    provider === 'brevo' ? parseBrevoPayload(payload) : parseResendPayload(payload)

  if (!parsed) {
    // Event type we don't handle (e.g. email.sent) — acknowledge silently
    return NextResponse.json({ ok: true, skipped: true })
  }

  const { email, kind, reason, isSoft, rawEventType } = parsed

  // The address is deliberately absent from every log line below. A webhook
  // log is operational telemetry and ends up wherever the platform ships
  // logs, so a bounce notice would otherwise quietly accumulate a list of
  // real customer addresses there.
  try {
    const log = await applyEventToEmailLog(provider, parsed)

    if (kind === 'delivered' || kind === 'clicked') {
      return NextResponse.json({ ok: true, [kind]: true, matched: Boolean(log) })
    }

    if (isSoft) {
      // One soft bounce is transient and does not suppress; repeated soft
      // bounces to the same lead do (finding #46).
      const suppressed = await maybeSuppressRepeatedSoftBounce(log, email)
      console.info(`[webhook/email] ${provider} soft bounce recorded`, { suppressed })
      return NextResponse.json({ ok: true, soft: true, suppressed })
    }

    // Hard bounce / complaint: suppress in every workspace holding the
    // address (the same email can belong to multiple workspaces).
    const workspaceIds = await resolveWorkspacesForEmail(email)
    if (workspaceIds.length === 0) {
      console.warn(`[webhook/email] ${provider} ${rawEventType}: no workspace for this address — cannot suppress`)
      return NextResponse.json({ ok: true, noWorkspace: true })
    }
    for (const workspaceId of workspaceIds) {
      const result = await suppressAddress(email, reason, workspaceId)
      console.info(
        `[webhook/email] ${provider} ${rawEventType} → address suppressed`,
        { workspaceId, leadUpdated: result.leadUpdated, alreadyExisted: result.alreadyExisted },
      )
    }
  } catch (err) {
    // Return 503 so the provider redelivers; every transition above is
    // idempotent, so a retry cannot double-count. Acknowledging here would
    // lose the bounce/complaint permanently.
    captureServerError(err, { area: `webhook/email:${rawEventType}`, provider })
    return NextResponse.json({ ok: false, error: 'processing_error' }, { status: 503 })
  }

  return NextResponse.json({ ok: true })
}
