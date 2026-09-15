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
  resolveOriginatingMessage,
  sanitizeBodyText,
} from './inboundReplies'

export type ReprocessOutcome =
  | { id: string; outcome: 'fetch-failed'; reason: string; status?: number }
  | { id: string; outcome: 'would-attach'; matchedBy: string; emailLogId: string }
  | { id: string; outcome: 'attached'; matchedBy: string; emailLogId: string; created: boolean }
  | { id: string; outcome: 'still-unmatched'; reason: string }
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
      const resolution = await resolveOriginatingMessage(threading, replyTokens)
      results.push(
        resolution.matched
          ? { id: row.id, outcome: 'would-attach', matchedBy: resolution.matchedBy, emailLogId: resolution.originating.id }
          : { id: row.id, outcome: 'still-unmatched', reason: resolution.reason },
      )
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
