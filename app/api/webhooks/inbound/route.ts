import { NextRequest, NextResponse } from 'next/server'
import { scopedIssue } from '@/lib/server/replyTracking'
import { forwardReplyCopy } from '@/lib/server/replyCopy'
import { prisma } from '@/lib/db/client'
import { verifyResendWebhook } from '@/lib/email/inbound/verifyResend'
import { fetchReceivedEmail } from '@/lib/email/inbound/resendReceiving'
import { extractReplyTokens } from '@/lib/email/replyAddress'
import {
  attachInboundReply,
  parseThreadingHeaders,
  sanitizeBodyText,
} from '@/lib/server/inboundReplies'
import { captureServerError } from '@/lib/observability/capture'

// ─── Types ────────────────────────────────────────────────────────────────────

interface InboundData {
  email_id?: string
  from?: string
  to?: string[]
  cc?: string[]
  /** The envelope recipients Resend actually accepted the message for. */
  received_for?: string[]
  subject?: string
  // Resend's `email.received` event carries none of the three fields below —
  // headers and body exist only on the Received Emails API. They are read when
  // present so a payload that does include them still works, but the API is
  // the source of truth.
  text?: string
  html?: string
  headers?: Record<string, string>
}

interface ResendInboundPayload {
  type?: string
  created_at?: string
  data?: InboundData
}

/** Reasons an inbound message is retained for review instead of attached. */
type UnmatchedReason =
  | 'no-threading-headers'
  | 'no-matching-message'
  | 'headers-unavailable'
  | 'sender-mismatch'
  | 'auto-reply'
  | 'delivery-status'
  | 'original-not-found'
  | 'duplicate-other-conversation'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseAddress(raw: string | undefined): string {
  if (!raw) return ''
  // Strip display name: "Jane Smith <jane@example.com>" → "jane@example.com"
  const match = raw.match(/<([^>]+)>/)
  return (match ? match[1] : raw).toLowerCase().trim()
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** `"A <a@x>", b@y` → ['A <a@x>', 'b@y']. Commas inside quoted names are rare and harmless here. */
function splitAddressHeader(value: string | undefined): string[] {
  return value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []
}

/** Header names lowercased, so payload and API headers are read the same way. */
function lowercaseKeys(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers ?? {})) if (typeof v === 'string') out[k.toLowerCase()] = v
  return out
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

  // 3. Parse JSON — treat as untrusted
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
  const recipients = [...asStringList(data.to), ...asStringList(data.cc), ...asStringList(data.received_for)]
  const emailId = typeof data.email_id === 'string' ? data.email_id : null
  const fromEmail = parseAddress(typeof data.from === 'string' ? data.from : '')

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
      captureServerError(err, { area: 'webhook/inbound:dedup', provider: 'resend' })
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
      // The row exists. It is only a duplicate if the first attempt actually
      // finished: a row left `processed: false` by a transient failure must
      // be reprocessed on redelivery, or the reply is lost forever while the
      // provider believes it was delivered (finding #45).
      const prior = emailId
        ? await prisma.webhookLog
            .findFirst({
              where: { provider: 'resend-inbound', eventType: 'email.received', emailId },
              select: { id: true, processed: true },
            })
            .catch(() => null)
        : null
      if (!prior || prior.processed) {
        console.info('[webhook/inbound] Duplicate event rejected by unique index:', emailId)
        return NextResponse.json({ ok: true, duplicate: true })
      }
      console.info('[webhook/inbound] Reprocessing previously failed event:', emailId)
      logId = prior.id
    } else {
      captureServerError(err, { area: 'webhook/inbound:webhookLog', provider: 'resend' })
      // Any other database error is non-fatal — proceed with processing.
      // If processing then fails we return 5xx, so the provider redelivers.
    }
  }

  // 7. Validate we have a usable from address; if not, log and acknowledge
  if (!fromEmail) {
    console.warn('[webhook/inbound] No from address in payload, skipping')
    await finaliseLog(logId, true, 'no-from-address', t0)
    return NextResponse.json({ ok: true, skipped: true })
  }

  try {
    // 8. Fetch the message itself. The webhook carries no headers and no body;
    //    both exist only on the Received Emails API, so without this read every
    //    reply is indistinguishable from mail with no threading headers.
    const received = emailId ? await fetchReceivedEmail(emailId) : null
    if (received && !received.ok) {
      console.warn('[webhook/inbound] Could not fetch received email', { emailId, reason: received.reason, status: received.status })
      // Without the fetched headers/body we cannot resolve the reply from
      // threading headers, and the payload itself carries neither. A
      // transient fetch failure (5xx / 429 / network) must not be finalised
      // as "unmatched": return 503 so the provider redelivers and the
      // unprocessed log row above lets that redelivery reprocess instead of
      // reading as a duplicate. Permanent failures (restricted/not-configured
      // key, not-found) carry no status in some cases, but redelivery cannot
      // fix them, so they fall through: a reply token in the recipient list
      // can still attach, and anything else is retained headers-unavailable.
      const status = typeof received.status === 'number' ? received.status : null
      const transient =
        received.reason === 'network-error' || status === 429 || (status !== null && status >= 500)
      const hasPayloadFallback = Boolean(data.headers || data.text || data.html)
      if (!hasPayloadFallback && transient) {
        await finaliseLog(logId, false, await scopedIssue('processing', recipients), t0)
        return NextResponse.json({ ok: false, error: 'transient_fetch_failure' }, { status: 503 })
      }
    }

    const payloadHeaders = lowercaseKeys(data.headers)
    const headers = received?.ok ? received.headers : payloadHeaders
    const text = received?.ok ? received.text : data.text ?? null
    const html = received?.ok ? received.html : data.html ?? null
    const threading = parseThreadingHeaders(headers)
    // The reply token, from `replies+<token>@domain`. Read from the webhook's
    // own recipient lists, which need no API call, so a reply still resolves
    // when the fetch above failed; the fetched headers add To/Cc as delivered.
    const replyTokens = extractReplyTokens([
      ...recipients,
      ...splitAddressHeader(headers['to']),
      ...splitAddressHeader(headers['cc']),
      ...splitAddressHeader(headers['delivered-to']),
    ])
    const bodyText = sanitizeBodyText(text, html)
    const subject = typeof data.subject === 'string' ? data.subject : null
    const receivedAt = payload.created_at ? new Date(payload.created_at) : new Date()

    // 9. Resolve and attach, from message identifiers only.
    const result = await attachInboundReply({ emailId, fromEmail, subject, bodyText, receivedAt, threading, replyTokens, headers })

    if (result.status === 'unmatched') {
      // When the fetch failed we never saw the real headers, so "no threading
      // headers" would be a false statement about the message. Say what actually
      // happened; the row keeps `email_id` so it can be reprocessed.
      const reason: UnmatchedReason =
        result.reason === 'no-threading-headers' && received && !received.ok
          ? 'headers-unavailable'
          : result.reason
      await retainUnmatched({
        payload,
        emailId,
        fromEmail,
        data,
        inReplyToRaw: headers['in-reply-to'] ?? null,
        referencesRaw: headers['references'] ?? null,
        bodyText: bodyText || null,
        bodyHtml: html,
        reason,
      })
      console.info('[webhook/inbound] Unmatched reply retained for review', { reason, emailId })
      await finaliseLog(logId, true, received && !received.ok ? await scopedIssue('content', recipients) : reason, t0)
      return NextResponse.json({ ok: true, unmatched: true, reason })
    }

    if (result.status === 'ignored') {
      // Auto-reply / delivery-status / sender that does not match the lead:
      // retained for review, never recorded as a reply, sequence untouched.
      await retainUnmatched({
        payload,
        emailId,
        fromEmail,
        data,
        inReplyToRaw: headers['in-reply-to'] ?? null,
        referencesRaw: headers['references'] ?? null,
        bodyText: bodyText || null,
        bodyHtml: html,
        reason: result.reason,
      })
      console.info('[webhook/inbound] Inbound message ignored as reply', { reason: result.reason, emailId })
      await finaliseLog(logId, true, result.reason, t0)
      return NextResponse.json({ ok: true, ignored: true, reason: result.reason })
    }

    if (result.status === 'no-workspace') {
      console.warn('[webhook/inbound] Originating message has no workspace, skipping')
      await finaliseLog(logId, true, 'no-workspace-on-originating', t0)
      return NextResponse.json({ ok: true, skipped: true })
    }

    console.info(
      // Identifiers only. A webhook log line is operational telemetry and ends
      // up wherever the platform ships logs, so it must not carry a customer's
      // name, address or anything from their message.
      `[webhook/inbound] Reply attached via ${result.matchedBy}`,
      { leadId: result.leadId, emailLogId: result.emailLogId },
    )

    // Never copy a duplicate, an ignored message or a reply without a stable ID.
    const copy = result.created && emailId
      ? await forwardReplyCopy({ emailId, emailLogId: result.emailLogId, fromEmail, bodyText })
      : 'skipped'
    const issue = copy === 'failed' ? 'copy' : received && !received.ok ? 'content' : null
    await finaliseLog(logId, true, issue ? await scopedIssue(issue, recipients, result.emailLogId) : null, t0)
    return NextResponse.json({ ok: true })
  } catch (err) {
    // Processing error — return 503 so the provider redelivers. The log row
    // stays `processed: false`, and the unique-violation path above
    // reprocesses it instead of answering "duplicate" (finding #45).
    // Reply recording is idempotent on the provider message id, so a retry
    // after a partial success cannot double-record.
    // Deliberately no from-address here: a failure path is exactly where a
    // customer's address would otherwise end up in the logs.
    captureServerError(err, { area: 'webhook/inbound:process', provider: 'resend' })
    await finaliseLog(logId, false, await scopedIssue('processing', recipients), t0)
    return NextResponse.json({ ok: false, error: 'processing_error' }, { status: 503 })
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
 * Nothing is lost and nothing is guessed. The row records the message as it
 * arrived — addresses, subject, body, the threading headers and the untouched
 * payload — together with the reason resolution failed, so a person can see
 * *why* it did not match and reprocess it later without asking the provider to
 * redeliver. It is not attributed to anybody.
 *
 * Retries are idempotent: `(provider, providerInboundId, eventId)` is unique, so
 * a redelivered message leaves one row. A unique violation here means "already
 * stored", which is a success, not an error.
 */
async function retainUnmatched(input: {
  payload: ResendInboundPayload
  emailId: string | null
  fromEmail: string
  data: InboundData
  inReplyToRaw: string | null
  referencesRaw: string | null
  bodyText: string | null
  bodyHtml: string | null
  reason: UnmatchedReason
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
        bodyText: input.bodyText,
        bodyHtml: input.bodyHtml,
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
    // Retention is the only record of this message. Swallowing the failure
    // and acknowledging would lose it permanently, so let it propagate:
    // the caller returns 503 and the provider redelivers (finding #45).
    captureServerError(err, { area: 'webhook/inbound:retainUnmatched', provider: 'resend' })
    throw err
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
