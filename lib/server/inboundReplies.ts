/**
 * Attaching an inbound reply to the conversation it answers.
 *
 * Shared by the Resend inbound webhook and by the one-time reprocessing of
 * messages that were retained as unmatched, so both make the same decision from
 * the same identifiers.
 *
 * All outbound mail shares one common Reply-To, so the address a reply arrives
 * at says nothing about who it belongs to. Identity comes only from the
 * threading headers. There is deliberately no address-based fallback: two
 * members may own the same lead address and two workspaces may register the
 * same sender address, so any guess from an address can credit the wrong person
 * or the wrong tenant. An identifier we do not recognise yields "unmatched" —
 * never an attribution.
 */
import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import { normalizeMessageId, parseMessageIdList } from '@/lib/email/messageId'
import { recordProviderReply } from './replies'
import { classifyInboundReply, senderMatchesLead } from './replyGuards'

// ─── Body text ────────────────────────────────────────────────────────────────

const BODY_MAX_LENGTH = 50_000

/** Strip all HTML and convert to readable plain text. */
function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|blockquote|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, '')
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
 * Safe inert plain text from an inbound message's body parts.
 *
 * Prefers the plain-text part; falls back to stripping the HTML part. Removes
 * control characters, collapses runs of blank lines and caps the length. The
 * result is never HTML, so it is safe to render as text without sanitising.
 */
export function sanitizeBodyText(text?: string | null, html?: string | null): string {
  let raw = ''
  if (text && text.trim()) raw = text
  else if (html) raw = htmlToText(html)
  raw = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
  raw = raw.replace(/\n{3,}/g, '\n\n').trim()
  if (raw.length > BODY_MAX_LENGTH) raw = raw.slice(0, BODY_MAX_LENGTH) + '\n[message truncated]'
  return raw
}

// ─── Resolution ───────────────────────────────────────────────────────────────

/** Everything the reply recorder needs off the message being answered. */
const ORIGINATING_SELECT = {
  id: true,
  leadId: true,
  // The brand is read off the exact message being answered. A reply belongs to
  // the identity that sent the original, never to whatever brand the address
  // happens to appear under elsewhere.
  brandId: true,
  workspaceId: true,
  lead: { select: { id: true, workspaceId: true, email: true } },
} as const

export type OriginatingMessage = {
  id: string
  leadId: string
  brandId: string
  workspaceId: string | null
  lead: { id: string; workspaceId: string; email: string } | null
}

export interface ThreadingHeaders {
  inReplyTo: string | null
  references: string[]
}

/** Parses raw `In-Reply-To` / `References` header values. */
export function parseThreadingHeaders(headers: Record<string, string | undefined> | null | undefined): ThreadingHeaders {
  return {
    inReplyTo: normalizeMessageId(headers?.['in-reply-to']),
    references: parseMessageIdList(headers?.['references']),
  }
}

export type Resolution =
  | { matched: true; originating: OriginatingMessage; matchedBy: string }
  | { matched: false; reason: 'no-threading-headers' | 'no-matching-message' }

/**
 * Finds the one message a reply answers.
 *
 *   0. reply token   → `replyToken`, from a `replies+<token>@domain` recipient.
 *      The primary path: both providers replace our `Message-ID`, but a reply
 *      is always sent *to* the Reply-To. Used only when the recipients name
 *      exactly one known token; two different known tokens (a reply-all that
 *      crosses conversations) is ambiguous and falls through.
 *   1. `In-Reply-To` → `rfcMessageId` (unique; minted by us before sending)
 *   2. `References`  → `rfcMessageId`, walked from the end, so the most precise
 *      referenced message wins rather than our newest row
 *   3. any candidate → Brevo `providerMessageId`, only when exactly one Brevo
 *      message carries it
 *
 * Steps 1–3 are kept as fallbacks for mail sent before tokens existed and for
 * any path that ever loses the sub-address.
 *
 * Step 3 exists because Brevo reports the `Message-ID` it put on the wire in its
 * send response, and that value is stored as `providerMessageId`. For mail sent
 * before we minted our own identifier it is the only one there is; for newer
 * mail it guards against Brevo having replaced our header with its own. It is
 * Brevo-only by construction: Resend's stored value is an API UUID that never
 * appears in a reply header. `providerMessageId` is not unique in the schema, so
 * a value shared by more than one row is treated as unrecognised rather than
 * picking one.
 */
export async function resolveOriginatingMessage(
  threading: ThreadingHeaders,
  replyTokens: readonly string[] = [],
): Promise<Resolution> {
  if (replyTokens.length) {
    const rows = await prisma.emailLog.findMany({
      where: { replyToken: { in: [...replyTokens] } },
      select: ORIGINATING_SELECT,
      take: 2,
    })
    if (rows.length === 1) return { matched: true, originating: rows[0]!, matchedBy: 'reply-token' }
  }

  const { inReplyTo, references } = threading
  if (!inReplyTo && references.length === 0) {
    return { matched: false, reason: replyTokens.length ? 'no-matching-message' : 'no-threading-headers' }
  }

  if (inReplyTo) {
    const found = await prisma.emailLog.findFirst({ where: { rfcMessageId: inReplyTo }, select: ORIGINATING_SELECT })
    if (found) return { matched: true, originating: found, matchedBy: 'in-reply-to/rfc' }
  }

  for (const candidate of [...references].reverse()) {
    const found = await prisma.emailLog.findFirst({ where: { rfcMessageId: candidate }, select: ORIGINATING_SELECT })
    if (found) return { matched: true, originating: found, matchedBy: 'references/rfc' }
  }

  const candidates = [inReplyTo, ...[...references].reverse()].filter((c): c is string => Boolean(c))
  for (const candidate of candidates) {
    const rows = await prisma.emailLog.findMany({
      where: { providerMessageId: candidate, provider: 'brevo' },
      select: ORIGINATING_SELECT,
      take: 2,
    })
    if (rows.length === 1) return { matched: true, originating: rows[0]!, matchedBy: 'brevo-provider-id' }
  }

  return { matched: false, reason: 'no-matching-message' }
}

// ─── Attachment ───────────────────────────────────────────────────────────────

export type AttachResult =
  | { status: 'attached'; matchedBy: string; leadId: string; emailLogId: string; created: boolean }
  | { status: 'unmatched'; reason: 'no-threading-headers' | 'no-matching-message' }
  | {
      status: 'ignored'
      reason:
        | 'sender-mismatch'
        | 'auto-reply'
        | 'delivery-status'
        | 'original-not-found'
        | 'duplicate-other-conversation'
    }
  | { status: 'no-workspace' }

export type PreviewResult =
  | { status: 'would-attach'; matchedBy: string; leadId: string; emailLogId: string }
  | Exclude<AttachResult, { status: 'attached' }>

interface InboundReplyInput {
  fromEmail: string
  subject: string | null
  bodyText: string
  threading: ThreadingHeaders
  /** Tokens from `replies+<token>@domain` recipients; see `extractReplyTokens`. */
  replyTokens?: readonly string[]
  /** Raw inbound headers, for auto-reply / DSN classification. */
  headers?: Record<string, string | undefined> | null
}

/**
 * Resolution plus every guard that can refuse a reply, shared by attaching
 * and by dry-run preview so the two can never disagree about whether a
 * message would attach.
 */
async function resolveAndGuard(
  input: InboundReplyInput,
): Promise<
  | { ok: true; originating: OriginatingMessage; matchedBy: string; workspaceId: string }
  | { ok: false; result: Exclude<AttachResult, { status: 'attached' }> }
> {
  const resolution = await resolveOriginatingMessage(input.threading, input.replyTokens)
  if (!resolution.matched) {
    return { ok: false, result: { status: 'unmatched', reason: resolution.reason } }
  }

  const { originating, matchedBy } = resolution
  // Taken from the message's own columns: they are the authoritative placement
  // of the thing being answered, and `recordProviderReply` re-validates them.
  const workspaceId = originating.workspaceId ?? originating.lead?.workspaceId
  if (!workspaceId) return { ok: false, result: { status: 'no-workspace' } }

  // Finding #47: referencing the conversation is not proof the lead wrote
  // this. An auto-reply/DSN is not a human reply, and a sender who is
  // neither the lead nor on the lead's company domain must not be able to
  // forge a reply, stop the sequence, or inject body text. The caller
  // retains these for review instead of recording them.
  const classification = classifyInboundReply({
    fromEmail: input.fromEmail,
    subject: input.subject,
    bodyText: input.bodyText,
    headers: input.headers,
  })
  if (classification !== 'human') {
    return { ok: false, result: { status: 'ignored', reason: classification } }
  }
  if (originating.lead && !senderMatchesLead(input.fromEmail, originating.lead.email)) {
    return { ok: false, result: { status: 'ignored', reason: 'sender-mismatch' } }
  }

  return { ok: true, originating, matchedBy, workspaceId }
}

/**
 * What attaching this message would do, writing nothing.
 *
 * Runs the same resolution and guards as `attachInboundReply` — including
 * sender and auto-reply checks — so a dry run cannot promise an attach the
 * real run would refuse.
 */
export async function previewInboundReply(input: InboundReplyInput): Promise<PreviewResult> {
  const guarded = await resolveAndGuard(input)
  if (!guarded.ok) return guarded.result
  return {
    status: 'would-attach',
    matchedBy: guarded.matchedBy,
    leadId: guarded.originating.leadId,
    emailLogId: guarded.originating.id,
  }
}

/**
 * Resolves a reply and, when it matches, records it against that conversation.
 *
 * Recording is idempotent on the inbound message id, stops the lead's remaining
 * cold outreach and notifies the owner once.
 */
export async function attachInboundReply(input: {
  /** Resend's id for the received message; the reply's dedupe key. */
  emailId: string | null
  receivedAt: Date
} & InboundReplyInput): Promise<AttachResult> {
  const guarded = await resolveAndGuard(input)
  if (!guarded.ok) return guarded.result
  const { originating, matchedBy, workspaceId } = guarded

  // With no provider id there is nothing to deduplicate on, so derive a
  // stable one from the message itself. The same redelivery then hits the
  // duplicate path (which re-runs the stop) instead of recording twice —
  // and unlike the old flag-only path, the reply body is stored, the
  // sequence stops and the owner is notified.
  const providerMessageId =
    input.emailId ??
    `no-id:${crypto
      .createHash('sha256')
      .update(
        [
          originating.id,
          input.fromEmail.toLowerCase(),
          input.subject ?? '',
          input.receivedAt.toISOString(),
          input.bodyText,
        ].join('\n'),
      )
      .digest('hex')}`

  const result = await recordProviderReply({
    workspaceId,
    brandId: originating.brandId,
    leadId: originating.leadId,
    emailLogId: originating.id,
    providerMessageId,
    fromEmail: input.fromEmail,
    subject: input.subject,
    bodyText: input.bodyText,
    receivedAt: input.receivedAt,
  })

  // A refusal here must never be reported as attached: the caller retains
  // ignored mail for review, while an "attached" answer finalises the
  // webhook as processed and the reply is lost with a success log.
  if (!result.created && result.reason !== 'duplicate') {
    return { status: 'ignored', reason: result.reason }
  }

  return {
    status: 'attached',
    matchedBy,
    leadId: originating.leadId,
    emailLogId: originating.id,
    created: result.created,
  }
}
