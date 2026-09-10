import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { markLeadReplied } from '@/lib/db/leads'
import { verifyResendWebhook } from '@/lib/webhooks/verifyResend'
import { markEmailReplied } from '@/lib/db/emails'
import { normalizeProviderMessageId } from '@/lib/email/messageId'
import { recordProviderReply } from '@/lib/server/replies'
import { getResend } from '@/lib/email/providers/resend'

// ─── Types ────────────────────────────────────────────────────────────────────

interface InboundHeaders {
  'message-id'?: string
  'in-reply-to'?: string
  references?: string
  [key: string]: string | undefined
}

interface InboundData {
  email_id?: string
  from?: string
  to?: string[]
  subject?: string
  text?: string   // plain-text body from provider (preferred)
  html?: string   // HTML body — will be stripped to plain text; never stored as-is
  headers?: InboundHeaders
}

// ─── Body sanitizer ───────────────────────────────────────────────────────────

const BODY_MAX_LENGTH = 50_000

/** Strip all HTML and convert to readable plain text. */
function htmlToText(html: string): string {
  return html
    // Remove script/style blocks including their content
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    // Block-level elements → newlines
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|blockquote|li|tr|h[1-6])>/gi, '\n')
    // Strip all remaining tags
    .replace(/<[^>]*>/g, '')
    // Decode common HTML entities
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
}

/**
 * Produce safe inert plain text from inbound email body fields.
 * Prefers the provider's plain-text part; falls back to HTML→text stripping.
 * Strips control characters, collapses excessive blank lines, caps length.
 * Result is NEVER HTML — safe to display in a <pre> without dangerouslySetInnerHTML.
 */
function sanitizeBodyText(text?: string, html?: string): string {
  let raw = ''
  if (text && text.trim()) {
    raw = text
  } else if (html) {
    raw = htmlToText(html)
  }
  // Strip control characters (preserve \t \n \r)
  raw = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
  // Collapse 3+ consecutive newlines to 2
  raw = raw.replace(/\n{3,}/g, '\n\n')
  raw = raw.trim()
  if (raw.length > BODY_MAX_LENGTH) {
    raw = raw.slice(0, BODY_MAX_LENGTH) + '\n[message truncated]'
  }
  return raw
}

interface ResendInboundPayload {
  type?: string
  created_at?: string
  data?: InboundData
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseAddress(raw: string | undefined): string {
  if (!raw) return ''
  // Strip display name: "Jane Smith <jane@example.com>" → "jane@example.com"
  const match = raw.match(/<([^>]+)>/)
  return (match ? match[1] : raw).toLowerCase().trim()
}

// ─── Route ────────────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  const t0 = Date.now()

  // 1. Read raw body first (needed for signature verification)
  let rawBody: string
  try {
    rawBody = await request.text()
  } catch {
    return NextResponse.json({ error: 'Cannot read body' }, { status: 400 })
  }

  // 2. Verify Svix signature using the inbound-specific secret (falls back to the
  //    shared bounce/complaint secret when RESEND_INBOUND_WEBHOOK_SECRET is not set).
  const inboundSecret =
    process.env.RESEND_INBOUND_WEBHOOK_SECRET ?? process.env.RESEND_WEBHOOK_SECRET
  if (!verifyResendWebhook(request, rawBody, inboundSecret)) {
    console.warn('[webhook/inbound] Signature verification failed')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // 3. Parse JSON — treat as untrusted; read ONLY from/to/subject/threading headers
  let payload: ResendInboundPayload
  try {
    payload = JSON.parse(rawBody) as ResendInboundPayload
  } catch {
    console.warn('[webhook/inbound] Invalid JSON')
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // 4. Only handle email.received — acknowledge everything else silently
  if (payload.type !== 'email.received') {
    return NextResponse.json({ ok: true, skipped: true })
  }

  const data = payload.data ?? {}
  const emailId = typeof data.email_id === 'string' ? data.email_id : null
  const fromRaw = typeof data.from === 'string' ? data.from : ''
  const fromEmail = parseAddress(fromRaw)

  // 5. Idempotency — check whether we already processed this email_id
  if (emailId) {
    try {
      const existing = await prisma.webhookLog.findFirst({
        where: { provider: 'resend-inbound', emailId, processed: true },
        select: { id: true },
      })
      if (existing) {
        console.info('[webhook/inbound] Duplicate event, already processed:', emailId)
        return NextResponse.json({ ok: true, duplicate: true })
      }
    } catch (err) {
      // DB error on dedup check — proceed rather than block
      console.error('[webhook/inbound] Dedup check failed:', err)
    }
  }

  // 6. Create a WebhookLog row to mark receipt (before processing to survive crashes)
  let logId: string | null = null
  try {
    const log = await prisma.webhookLog.create({
      data: {
        provider: 'resend-inbound',
        eventType: 'email.received',
        payload: payload as object,
        emailId,
        processed: false,
      },
    })
    logId = log.id
  } catch (err) {
    // A unique violation on (provider, eventType, emailId) means this exact
    // event was already received. That is the authoritative dedup answer: the
    // read above can be raced, this cannot.
    if (isUniqueViolation(err)) {
      console.info('[webhook/inbound] Duplicate event rejected by unique index:', emailId)
      return NextResponse.json({ ok: true, duplicate: true })
    }
    console.error('[webhook/inbound] Failed to create WebhookLog:', err)
    // Any other database error is non-fatal — proceed with processing.
  }

  // 7. Validate we have a usable from address; if not, log and acknowledge
  if (!fromEmail) {
    console.warn('[webhook/inbound] No from address in payload, skipping')
    await finaliseLog(logId, true, 'no-from-address', t0)
    return NextResponse.json({ ok: true, skipped: true })
  }

  // 8. Resolve the conversation from provider identifiers, not from the address.
  //
  //    Two members of the same workspace may each own the same address. Matching
  //    on the address alone would attach one person's reply to the other's lead
  //    and mix their conversations, so the In-Reply-To header is authoritative:
  //    it identifies the exact EmailLog we sent, which in turn identifies the
  //    lead, its owner and its workspace.
  try {
    const inReplyTo = normalizeProviderMessageId(data.headers?.['in-reply-to'])

    let originating: {
      id: string
      leadId: string
      brandId: string
      workspaceId: string | null
      lead: { id: string; workspaceId: string; firstName: string; lastName: string }
    } | null = null

    if (inReplyTo) {
      originating = await prisma.emailLog.findFirst({
        where: { providerMessageId: inReplyTo },
        select: {
          id: true,
          leadId: true,
          // The brand is read off the exact message being answered. A reply
          // belongs to the identity that sent the original, never to whatever
          // brand the address happens to appear under elsewhere.
          brandId: true,
          workspaceId: true,
          lead: { select: { id: true, workspaceId: true, firstName: true, lastName: true } },
        },
      })
    }

    if (!originating) {
      // Without a resolvable identifier we deliberately do not guess. Attaching
      // by address could credit the wrong owner, so the event is acknowledged
      // and recorded as unmatched instead. See docs/PHASE_5_BACKEND.md for the
      // provider configuration needed to make In-Reply-To reliable.
      console.info(
        '[webhook/inbound] No originating email resolved for reply from',
        fromEmail,
        inReplyTo ? '(In-Reply-To did not match a sent message)' : '(no In-Reply-To header)',
      )
      await finaliseLog(logId, true, 'unresolved-conversation', t0)
      return NextResponse.json({ ok: true, unmatched: true })
    }

    // BUG 1 FIX: Resend's inbound webhook delivers only metadata — text/html are
    // never in the payload. Fetch the real body via the Received Emails API.
    let fetchedText: string | undefined
    let fetchedHtml: string | undefined
    if (emailId) {
      try {
        const { data: received, error } = await getResend().emails.receiving.get(emailId)
        if (error) {
          console.warn('[webhook/inbound] Resend body fetch error:', error.message)
        } else if (received) {
          fetchedText = received.text ?? undefined
          fetchedHtml = received.html ?? undefined
        }
      } catch (err) {
        console.warn('[webhook/inbound] Resend receiving.get threw:', err)
      }
    }
    const bodyText = sanitizeBodyText(fetchedText, fetchedHtml)
    const subject = typeof data.subject === 'string' ? data.subject : null
    const receivedAt = payload.created_at ? new Date(payload.created_at) : new Date()

    // One reply, attached to exactly one conversation. recordProviderReply is
    // idempotent on the provider message id, stops the lead's remaining cold
    // outreach and notifies the owner once.
    if (emailId) {
      await recordProviderReply({
        workspaceId: originating.lead.workspaceId,
        brandId: originating.brandId,
        leadId: originating.lead.id,
        emailLogId: originating.id,
        providerMessageId: emailId,
        fromEmail,
        subject,
        bodyText,
        receivedAt,
      })
    } else {
      // No provider id to deduplicate on; flag the lead without storing a body.
      await markLeadReplied(originating.lead.id)
      await markEmailReplied(originating.id)
    }

    console.info(
      `[webhook/inbound] Reply attached to ${originating.lead.firstName} ${originating.lead.lastName}`,
      { leadId: originating.lead.id, emailLogId: originating.id },
    )

    await finaliseLog(logId, true, null, t0)
    return NextResponse.json({ ok: true })
  } catch (err) {
    // Processing error — log but always return 200 to prevent retry storms
    console.error('[webhook/inbound] Failed to process inbound email for:', fromEmail, err)
    await finaliseLog(logId, false, String(err), t0)
    return NextResponse.json({ ok: true, error: 'processing_error' })
  }
}

async function finaliseLog(
  logId: string | null,
  success: boolean,
  error: string | null,
  t0: number,
): Promise<void> {
  if (!logId) return
  try {
    await prisma.webhookLog.update({
      where: { id: logId },
      data: {
        processed: success,
        processorMs: Date.now() - t0,
        error,
        processedAt: new Date(),
      },
    })
  } catch {
    // Best-effort — don't let log update failure bubble
  }
}

/** Prisma's unique-constraint failure code. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}
