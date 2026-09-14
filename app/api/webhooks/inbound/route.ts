import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { markLeadReplied } from '@/lib/db/leads'
import { verifyResendWebhook } from '@/lib/webhooks/verifyResend'
import { markEmailReplied } from '@/lib/db/emails'
import { normalizeMessageId, parseMessageIdList } from '@/lib/email/messageId'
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

/** Everything the reply recorder needs off the message being answered. */
const ORIGINATING_SELECT = {
  id: true,
  leadId: true,
  // The brand is read off the exact message being answered. A reply belongs to
  // the identity that sent the original, never to whatever brand the address
  // happens to appear under elsewhere.
  brandId: true,
  workspaceId: true,
  lead: { select: { id: true, workspaceId: true, firstName: true, lastName: true } },
} as const

/** The shape `ORIGINATING_SELECT` returns. */
type OriginatingMessage = {
  id: string
  leadId: string
  brandId: string
  workspaceId: string | null
  lead: { id: string; workspaceId: string; firstName: string; lastName: string } | null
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

  // 8. Resolve the conversation from message identifiers, never from addresses.
  //
  //    All outbound mail shares one common Reply-To, so the address a reply
  //    arrives at says nothing about who it belongs to. Identity comes from the
  //    threading headers: `In-Reply-To` names the exact message being answered,
  //    and that message already knows its workspace, owner, lead and campaign.
  //
  //    There is deliberately no address-based fallback. Two members of one
  //    workspace may each own the same lead address, and two workspaces may each
  //    register the same sender address, so any guess from an address can credit
  //    the wrong person or the wrong tenant. An identifier we do not recognise
  //    produces an unmatched record for review — never an attribution.
  try {
    const inReplyTo = normalizeMessageId(data.headers?.['in-reply-to'])
    const references = parseMessageIdList(data.headers?.references)

    let originating: OriginatingMessage | null = null
    let matchedBy: string | null = null

    // ── 1. In-Reply-To against our own RFC Message-ID ───────────────────────
    //
    // The primary path. We mint this identifier ourselves before the send and
    // put it on the wire, so it is the same value whichever provider delivered
    // the message — which is what makes Resend-sent conversations resolvable at
    // all. The column is unique, so a match is unambiguous.
    if (inReplyTo) {
      originating = await prisma.emailLog.findFirst({
        where: { rfcMessageId: inReplyTo },
        select: ORIGINATING_SELECT,
      })
      if (originating) matchedBy = 'in-reply-to/rfc'
    }

    // ── 2. References against our own RFC Message-ID ────────────────────────
    //
    // Used when In-Reply-To is absent or names a message we did not send.
    // `References` is ordered oldest-first and ends with the message being
    // answered, so the **last** entry we recognise is the most precise answer.
    // Walking from the end rather than taking the newest row by `createdAt` is
    // what keeps campaign attribution on the message the customer actually
    // replied to: answering Tuesday's mail must credit Tuesday, not Wednesday's
    // later message in the same thread.
    if (!originating && references.length) {
      for (const candidate of [...references].reverse()) {
        const found = await prisma.emailLog.findFirst({
          where: { rfcMessageId: candidate },
          select: ORIGINATING_SELECT,
        })
        if (found) {
          originating = found
          matchedBy = 'references/rfc'
          break
        }
      }
    }

    // ── 3. Legacy compatibility: historical Brevo mail ──────────────────────
    //
    // Messages sent before we minted our own identifier have `rfcMessageId`
    // null and only a `providerMessageId`. For Brevo that value *is* the RFC
    // Message-ID, so the match is exact and deterministic — the same kind of
    // identifier comparison as above, not a guess. Resend rows are unreachable
    // this way by construction, because their stored value is an API UUID that
    // never appears in a reply header; those remain unmatched, which is correct.
    //
    // Scoped to rows with no `rfcMessageId` so it can only ever serve genuinely
    // historical mail, and cannot shadow the primary path for new messages.
    if (!originating) {
      for (const candidate of [inReplyTo, ...[...references].reverse()].filter(Boolean) as string[]) {
        const found = await prisma.emailLog.findFirst({
          where: { providerMessageId: candidate, rfcMessageId: null, provider: 'brevo' },
          select: ORIGINATING_SELECT,
        })
        if (found) {
          originating = found
          matchedBy = 'legacy/brevo-provider-id'
          break
        }
      }
    }

    if (!originating) {
      // Nothing recognised it. The message is kept for manual review rather than
      // discarded: before this, an unresolvable reply was acknowledged with 200
      // and the body thrown away, so a real customer answer could vanish without
      // trace. No attribution is invented here.
      const reason = !inReplyTo && references.length === 0
        ? 'no-threading-headers'
        : 'no-matching-message'
      await retainUnmatched({
        payload,
        emailId,
        fromEmail,
        data,
        inReplyToRaw: data.headers?.['in-reply-to'] ?? null,
        referencesRaw: data.headers?.references ?? null,
        reason,
      })
      console.info('[webhook/inbound] Unmatched reply retained for review', { reason, emailId })
      await finaliseLog(logId, true, reason, t0)
      return NextResponse.json({ ok: true, unmatched: true, reason })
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
    // Taken from the message's own columns rather than through its lead
    // relation: they are the authoritative placement of the thing being
    // answered, and `recordProviderReply` re-validates the three together
    // before it writes anything.
    const workspaceId = originating.workspaceId ?? originating.lead?.workspaceId
    if (!workspaceId) {
      console.warn('[webhook/inbound] Originating message has no workspace, skipping')
      await finaliseLog(logId, true, 'no-workspace-on-originating', t0)
      return NextResponse.json({ ok: true, skipped: true })
    }

    if (emailId) {
      await recordProviderReply({
        workspaceId,
        brandId: originating.brandId,
        leadId: originating.leadId,
        emailLogId: originating.id,
        providerMessageId: emailId,
        fromEmail,
        subject,
        bodyText,
        receivedAt,
      })
    } else {
      // No provider id to deduplicate on; flag the lead without storing a body.
      await markLeadReplied(originating.leadId)
      await markEmailReplied(originating.id)
    }

    console.info(
      // Identifiers only. A webhook log line is operational telemetry and ends
      // up wherever the platform ships logs, so it must not carry a customer's
      // name, address or anything from their message.
      `[webhook/inbound] Reply attached via ${matchedBy ?? 'unknown'}`,
      { leadId: originating.leadId, emailLogId: originating.id },
    )

    await finaliseLog(logId, true, null, t0)
    return NextResponse.json({ ok: true })
  } catch (err) {
    // Processing error — log but always return 200 to prevent retry storms
    // Deliberately no from-address here: a failure path is exactly where a
    // customer's address would otherwise end up in the logs.
    console.error('[webhook/inbound] Failed to process inbound email', { emailId }, err)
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

/**
 * Keeps an inbound message we could not attach to any conversation.
 *
 * The point is that nothing is lost and nothing is guessed. The row records the
 * message as it arrived — addresses, subject, both body parts, the threading
 * headers and the untouched payload — together with the reason resolution
 * failed, so a person can see *why* it did not match and reprocess it later
 * without asking the provider to redeliver.
 *
 * It is not attributed to anybody. There is no lead, no owner and no workspace
 * on it unless the inbound address itself named one, because inferring those
 * from a from-address is exactly the guessing this phase removed.
 *
 * Retries are idempotent: `(provider, providerInboundId, eventId)` is unique, so
 * a provider redelivering the same message three times leaves one row. A unique
 * violation here means "already stored", which is a success, not an error.
 */
async function retainUnmatched(input: {
  payload: ResendInboundPayload
  emailId: string | null
  fromEmail: string
  data: InboundData
  inReplyToRaw: string | null
  referencesRaw: string | null
  reason: string
}): Promise<void> {
  try {
    await prisma.unprocessedInboundEmail.create({
      data: {
        provider: 'resend-inbound',
        providerInboundId: input.emailId,
        eventId: input.emailId,
        fromEmail: input.fromEmail,
        toAddresses: Array.isArray(input.data.to) ? input.data.to : [],
        subject: typeof input.data.subject === 'string' ? input.data.subject : null,
        bodyText: input.data.text ?? null,
        bodyHtml: input.data.html ?? null,
        inReplyTo: input.inReplyToRaw,
        references: input.referencesRaw,
        receivedAt: input.payload.created_at ? new Date(input.payload.created_at) : new Date(),
        reason: input.reason,
        rawPayload: input.payload as object,
      },
    })
  } catch (err) {
    if (isUniqueViolation(err)) {
      console.info('[webhook/inbound] Unmatched reply already retained:', input.emailId)
      return
    }
    // Never fail the webhook over bookkeeping — a 500 here would make the
    // provider retry a message we already decided we cannot route.
    console.error('[webhook/inbound] Failed to retain unmatched reply:', err)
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
