import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { markLeadReplied } from '@/lib/db/leads'
import { createLeadReplyIdempotent } from '@/lib/db/leadReplies'
import { verifyResendWebhook } from '@/lib/webhooks/verifyResend'
import { markEmailReplied } from '@/lib/db/emails'
import { normalizeProviderMessageId } from '@/lib/email/messageId'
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
    console.error('[webhook/inbound] Failed to create WebhookLog:', err)
    // Non-fatal — proceed with processing
  }

  // 7. Validate we have a usable from address; if not, log and acknowledge
  if (!fromEmail) {
    console.warn('[webhook/inbound] No from address in payload, skipping')
    await finaliseLog(logId, true, 'no-from-address', t0)
    return NextResponse.json({ ok: true, skipped: true })
  }

  // 8. Match leads — after C-11 the same email can exist in multiple workspaces.
  //    We process all of them so every workspace sees the reply.
  try {
    const leads = await prisma.lead.findMany({
      where: { email: { equals: fromEmail, mode: 'insensitive' } },
      select: { id: true, workspaceId: true, firstName: true, lastName: true },
    })

    if (leads.length === 0) {
      console.info('[webhook/inbound] No lead matched for:', fromEmail, '— ignoring (not a lead)')
      await finaliseLog(logId, true, 'no-lead-match', t0)
      return NextResponse.json({ ok: true, noMatch: true })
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
        // Body unavailable — reply is still recorded; bodyText will be empty
      }
    }
    const bodyText = sanitizeBodyText(fetchedText, fetchedHtml)

    // BUG 2 FIX: normalise In-Reply-To once here; the per-lead EmailLog lookup uses it below.
    const inReplyTo = normalizeProviderMessageId(data.headers?.['in-reply-to'])

    const subject = typeof data.subject === 'string' ? data.subject : null
    const receivedAt = payload.created_at ? new Date(payload.created_at) : new Date()

    for (const lead of leads) {
      // 9. Flag the lead — repliedAt, replyHandled=false, stage upgrade-if-earlier
      const updated = await markLeadReplied(lead.id)
      if (updated) {
        console.info(
          `[webhook/inbound] Flagged lead ${lead.firstName} ${lead.lastName} (${fromEmail}) in workspace ${lead.workspaceId}`,
          { leadId: lead.id, stage: updated.stage },
        )
      }

      // 9b. Mark the originating EmailLog REPLIED when In-Reply-To matches a sent
      //     email's providerMessageId. No-op if header absent or no match found.
      if (inReplyTo) {
        try {
          const emailLog = await prisma.emailLog.findFirst({
            where: { leadId: lead.id, providerMessageId: inReplyTo },
            select: { id: true },
          })
          if (emailLog) {
            await markEmailReplied(emailLog.id)
          }
        } catch (err) {
          console.warn('[webhook/inbound] markEmailReplied lookup failed for lead', lead.id, err)
        }
      }

      // 10. Store plain-text reply body per workspace (idempotent on providerMessageId).
      //     LeadReply.providerMessageId is globally @unique, so when the same email
      //     address exists in multiple workspaces only the first iteration stores the
      //     body — subsequent calls hit the upsert no-op path. The lead flag above
      //     fires for all workspaces regardless.
      if (emailId) {
        await createLeadReplyIdempotent({
          workspaceId: lead.workspaceId,
          leadId: lead.id,
          fromEmail,
          subject,
          bodyText,
          receivedAt,
          providerMessageId: emailId,
        })
      }
    }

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
