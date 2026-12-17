/**
 * Re-runs reply matching for inbound mail retained as unmatched.
 *
 * Exists for the messages stored while the webhook read threading headers off a
 * payload that never contains them: each was recorded as having no threading
 * headers, although the real message had them. Those rows kept Resend's
 * `email_id`, so the message can be fetched again and matched with exactly the
 * logic the webhook now uses — nobody has to reply a second time.
 *
 * Per row:
 *   - matched   → the reply is recorded (idempotent on `email_id`, so running
 *                 this twice records nothing twice), and the unmatched row is
 *                 marked reviewed with no reviewer, so it leaves the queue while
 *                 its audit record stays intact;
 *   - unmatched → the row is refreshed with the real headers, body and reason,
 *                 and stays in the queue;
 *   - ignored   → auto-reply / sender mismatch / refused recording; the row
 *                 keeps the real reason and stays in the queue;
 *   - fetch failed → nothing is written.
 *
 * `dryRun` performs the fetch and resolution and writes nothing at all.
 */
import { prisma } from '@/lib/db/client'
import { fetchReceivedEmail } from '@/lib/email/inbound/resendReceiving'
import { extractReplyTokens } from '@/lib/email/replyAddress'
import {
  attachInboundReply,
  parseThreadingHeaders,
  previewInboundReply,
  sanitizeBodyText,
} from './inboundReplies'

export type ReprocessOutcome =
  | { id: string; outcome: 'fetch-failed'; reason: string; status?: number }
  | { id: string; outcome: 'would-attach'; matchedBy: string; emailLogId: string }
  | { id: string; outcome: 'attached'; matchedBy: string; emailLogId: string; created: boolean }
  | { id: string; outcome: 'still-unmatched'; reason: string }
  | { id: string; outcome: 'ignored'; reason: string }
  | { id: string; outcome: 'no-workspace' }
  | { id: string; outcome: 'skipped'; reason: string }

export async function reprocessUnmatchedInbound(options: {
  dryRun: boolean
  /** Limit to these row ids. Omit to process every unreviewed Resend row. */
  ids?: string[]
}): Promise<ReprocessOutcome[]> {
  const rows = await prisma.unprocessedInboundEmail.findMany({
    where: { provider: 'resend-inbound', reviewed: false },
    orderBy: { receivedAt: 'asc' },
    select: { id: true, providerInboundId: true, fromEmail: true, subject: true, receivedAt: true, toAddresses: true, rawPayload: true },
  })

  const selected = options.ids ? rows.filter((r) => options.ids!.includes(r.id)) : rows
  const results: ReprocessOutcome[] = []

  for (const row of selected) {
    if (!row.providerInboundId) {
      results.push({ id: row.id, outcome: 'skipped', reason: 'no email_id stored' })
      continue
    }

    const received = await fetchReceivedEmail(row.providerInboundId)
    if (!received.ok) {
      results.push({ id: row.id, outcome: 'fetch-failed', reason: received.reason, status: received.status })
      continue
    }

    const threading = parseThreadingHeaders(received.headers)
    const payloadData = (row.rawPayload as { data?: { cc?: unknown; received_for?: unknown } } | null)?.data
    const replyTokens = extractReplyTokens([
      ...row.toAddresses,
      ...(Array.isArray(payloadData?.cc) ? payloadData.cc : []),
      ...(Array.isArray(payloadData?.received_for) ? payloadData.received_for : []),
      ...(received.headers['to'] ?? '').split(','),
      ...(received.headers['cc'] ?? '').split(','),
    ])
    const bodyText = sanitizeBodyText(received.text, received.html)
    const refreshed = {
      inReplyTo: received.headers['in-reply-to'] ?? null,
      references: received.headers['references'] ?? null,
      bodyText: bodyText || null,
      bodyHtml: received.html,
    }

    if (options.dryRun) {
      // Preview runs the same guards as attaching — sender, auto-reply and
      // workspace included — so it cannot promise an attach the real run
      // would refuse.
      const preview = await previewInboundReply({
        fromEmail: row.fromEmail,
        subject: row.subject,
        bodyText,
        threading,
        replyTokens,
        headers: received.headers,
      })
      if (preview.status === 'would-attach') {
        results.push({ id: row.id, outcome: 'would-attach', matchedBy: preview.matchedBy, emailLogId: preview.emailLogId })
      } else if (preview.status === 'unmatched') {
        results.push({ id: row.id, outcome: 'still-unmatched', reason: preview.reason })
      } else if (preview.status === 'ignored') {
        results.push({ id: row.id, outcome: 'ignored', reason: preview.reason })
      } else {
        results.push({ id: row.id, outcome: 'no-workspace' })
      }
      continue
    }

    const result = await attachInboundReply({
      emailId: row.providerInboundId,
      fromEmail: row.fromEmail,
      subject: row.subject,
      bodyText,
      receivedAt: row.receivedAt,
      threading,
      replyTokens,
      // Without the fetched headers, header-based auto-reply detection is
      // lost and an out-of-office can attach as a human reply.
      headers: received.headers,
    })

    if (result.status === 'attached') {
      await prisma.unprocessedInboundEmail.update({
        where: { id: row.id },
        data: { ...refreshed, reviewed: true, reviewedAt: new Date() },
      })
      results.push({ id: row.id, outcome: 'attached', matchedBy: result.matchedBy, emailLogId: result.emailLogId, created: result.created })
    } else if (result.status === 'unmatched') {
      await prisma.unprocessedInboundEmail.update({
        where: { id: row.id },
        data: { ...refreshed, reason: result.reason },
      })
      results.push({ id: row.id, outcome: 'still-unmatched', reason: result.reason })
    } else if (result.status === 'ignored') {
      // Ignored is not no-workspace: keep the real reason on the row so the
      // queue says why this mail was refused.
      await prisma.unprocessedInboundEmail.update({
        where: { id: row.id },
        data: { ...refreshed, reason: result.reason },
      })
      results.push({ id: row.id, outcome: 'ignored', reason: result.reason })
    } else {
      await prisma.unprocessedInboundEmail.update({
        where: { id: row.id },
        data: { ...refreshed, reason: 'no-workspace-on-originating' },
      })
      results.push({ id: row.id, outcome: 'no-workspace' })
    }
  }

  return results
}
