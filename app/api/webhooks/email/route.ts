import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { suppressAddress, resolveWorkspaceForEmail } from '@/lib/email/suppression'
import { verifyResendWebhook } from '@/lib/webhooks/verifyResend'

// ─── Signature verification ───────────────────────────────────────────────────

function verifyBrevoSignature(request: NextRequest): boolean {
  const secret = process.env.BREVO_WEBHOOK_SECRET
  if (!secret) {
    if (process.env.NODE_ENV !== 'development') {
      console.error(
        '[verifyBrevoSignature] No BREVO_WEBHOOK_SECRET configured in production — rejecting request. ' +
        'Set BREVO_WEBHOOK_SECRET in your environment.',
      )
      return false
    }
    // development only: accept without verification
    return true
  }
  const header = request.headers.get('X-Brevo-Webhook-Secret')
  if (!header) return false
  return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(secret))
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

// ─── Route handler ────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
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

  const parsed =
    provider === 'brevo' ? parseBrevoPayload(payload) : parseResendPayload(payload)

  if (!parsed) {
    // Event type we don't handle (e.g. email.delivered) — acknowledge silently
    return NextResponse.json({ ok: true, skipped: true })
  }

  const { email, reason, isSoft, rawEventType } = parsed

  // Log soft bounces but do not suppress — a single soft bounce is transient
  if (isSoft) {
    console.info(`[webhook/email] Soft bounce from ${provider} for ${email} — skipping suppression`)
    return NextResponse.json({ ok: true, soft: true })
  }

  // ── Suppress + flag lead ─────────────────────────────────────────────────
  // Processing errors must not return non-2xx — providers would retry endlessly
  try {
    const workspaceId = await resolveWorkspaceForEmail(email)

    if (!workspaceId) {
      console.warn(`[webhook/email] No workspace found for ${email} (${rawEventType}) — cannot suppress`)
      return NextResponse.json({ ok: true, noWorkspace: true })
    }

    const result = await suppressAddress(email, reason, workspaceId)

    console.info(
      `[webhook/email] ${provider} ${rawEventType} → suppressed ${email}`,
      { workspaceId, leadUpdated: result.leadUpdated, alreadyExisted: result.alreadyExisted },
    )
  } catch (err) {
    // Log but acknowledge — the provider shouldn't retry our DB errors
    console.error('[webhook/email] Failed to suppress address:', email, err)
  }

  return NextResponse.json({ ok: true })
}
