import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { suppressAddress, resolveWorkspacesForEmail } from '@/lib/email/suppression'
import { verifyResendWebhook } from '@/lib/email/inbound/verifyResend'
import { markEmailOpenedByProviderMessageId } from '@/lib/db/emails'
import { consumeRateLimit } from '@/lib/security/rate-limiter'

// ─── Signature verification ───────────────────────────────────────────────────

function verifyBrevoSignature(request: NextRequest): boolean {
  const secret = process.env.BREVO_WEBHOOK_SECRET
  if (!secret) {
    if (process.env.NODE_ENV !== 'development') {
      console.error('[verifyBrevoSignature] No BREVO_WEBHOOK_SECRET configured in production — rejecting request.')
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

interface ParsedEvent {
  email: string
  reason: SuppressReason
  isSoft: boolean
  rawEventType: string
}

function parseBrevoPayload(payload: unknown): ParsedEvent | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Record<string, unknown>

  const eventType = typeof p.event === 'string' ? p.event : ''
  const email = typeof p.email === 'string' ? p.email.toLowerCase().trim() : ''
  if (!email) return null

  if (eventType === 'hard_bounce') {
    return { email, reason: 'bounce', isSoft: false, rawEventType: eventType }
  }
  if (eventType === 'soft_bounce') {
    return { email, reason: 'bounce', isSoft: true, rawEventType: eventType }
  }
  if (eventType === 'spam') {
    return { email, reason: 'complaint', isSoft: false, rawEventType: eventType }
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

  if (type === 'email.bounced') {
    const bounce = data.bounce && typeof data.bounce === 'object'
      ? (data.bounce as Record<string, unknown>)
      : {}
    const isSoft = bounce.status !== 'hard' && bounce.type !== 'permanent'
    return { email, reason: 'bounce', isSoft, rawEventType: type }
  }
  if (type === 'email.complained') {
    return { email, reason: 'complaint', isSoft: false, rawEventType: type }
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

// ─── Route handler ────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  // H-14: rate-limit per IP to prevent webhook endpoint abuse.
  // Legitimate providers send one event per delivery; burst throttling protects the DB.
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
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
    // Event type we don't handle (e.g. email.delivered) — acknowledge silently
    return NextResponse.json({ ok: true, skipped: true })
  }

  const { email, reason, isSoft, rawEventType } = parsed

  // Log soft bounces but do not suppress — a single soft bounce is transient.
  //
  // The address is deliberately absent from every log line below. A webhook log
  // is operational telemetry and ends up wherever the platform ships logs, so a
  // bounce notice would otherwise quietly accumulate a list of real customer
  // addresses there. The event type and provider are what make the line useful;
  // the address adds nothing an operator can act on, and the suppression rows
  // themselves record which address was affected.
  if (isSoft) {
    console.info(`[webhook/email] ${provider} soft bounce — skipping suppression`)
    return NextResponse.json({ ok: true, soft: true })
  }

  // ── Suppress + flag lead ─────────────────────────────────────────────────
  // Processing errors must not return non-2xx — providers would retry endlessly
  try {
    // After C-11 the same email can belong to multiple workspaces — suppress in all of them.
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
    // Log but acknowledge — the provider shouldn't retry our DB errors
    console.error('[webhook/email] Failed to suppress address', { provider, rawEventType }, err)
  }

  return NextResponse.json({ ok: true })
}
