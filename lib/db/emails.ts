import { prisma } from './client'
import { normalizeProviderMessageId } from '@/lib/email/messageId'
import { leadDisplayName } from '@/lib/names/leadName'
import { notifyUser } from '@/lib/server/notifications'

export async function getEmailLogById(id: string) {
  try {
    return await prisma.emailLog.findUnique({
      where: { id },
      include: {
        lead: { select: { firstName: true, lastName: true } },
        sentBy: { select: { name: true } },
      },
    })
  } catch (error) {
    console.error('[emails:getEmailLogById]', error)
    return null
  }
}

export async function getEmailLogsByLead(leadId: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { leadId },
      orderBy: { createdAt: 'desc' },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsByLead]', error)
    return null
  }
}

export async function getEmailLogsBySender(sentById: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { sentById },
      orderBy: { createdAt: 'desc' },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsBySender]', error)
    return null
  }
}

// M-06 / L-05: add skip so callers can paginate through logs without
// reloading from the beginning each time.
/**
 * The columns a list of emails needs.
 *
 * Deliberately excludes `body` — the full rendered message, by far the largest
 * column, which no list displays — and the internal keys `unsubscribeToken`,
 * `replyToken`, `rfcMessageId` and `idempotencyKey`. The list used to return
 * every column to the browser: up to 500 message bodies per request, plus the
 * token that attributes inbound replies and the token that unsubscribes a lead.
 */
const EMAIL_LIST_SELECT = {
  id: true,
  to: true,
  from: true,
  subject: true,
  status: true,
  outcome: true,
  source: true,
  provider: true,
  providerMessageId: true,
  leadId: true,
  campaignId: true,
  batchId: true,
  batchStepNumber: true,
  brandId: true,
  senderAccountId: true,
  sentById: true,
  ownerId: true,
  actingUserId: true,
  openedAt: true,
  repliedAt: true,
  clickedAt: true,
  bouncedAt: true,
  scheduledAt: true,
  uncertainAt: true,
  createdAt: true,
  sentBy: { select: { name: true } },
  lead: { select: { firstName: true, lastName: true, company: true } },
  brand: { select: { id: true, name: true } },
} as const

export async function getAllEmailLogs(
  workspaceId: string,
  brandIds: string[],
  limit = 100,
  skip = 0,
  sentById?: string,
  leadId?: string,
  ownerId?: string,
  campaignId?: string,
) {
  try {
    return await prisma.emailLog.findMany({
      where: {
        workspaceId,
        brandId: { in: brandIds },
        ...(sentById && { sentById }),
        ...(leadId && { leadId }),
        ...(campaignId && { campaignId }),
        ...(ownerId ? { OR: [{ ownerId }, { ownerId: null, sentById: ownerId }] } : {}),
      },
      select: EMAIL_LIST_SELECT,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip,
    })
  } catch (error) {
    console.error('[emails:getAllEmailLogs]', error)
    return null
  }
}

/**
 * Records that an email was opened — the one path every open signal takes.
 *
 * Opens arrive from three places: our tracking pixel, the provider's own open
 * webhook (Resend `email.opened`), and the
 * manual status API. The same email is often reported by more than one of
 * them, so:
 *
 *   - **The first open wins.** `openedAt` is set only while it is null, and the
 *     campaign's `opened` counter is incremented only when that write happened.
 *     A later signal for the same email changes nothing.
 *   - **Status is never downgraded.** It moves to OPENED only from SENT. An email
 *     already REPLIED, CLICKED or BOUNCED keeps that status; the open is still
 *     recorded in `openedAt`. The previous write set OPENED unconditionally, so
 *     an open event arriving after a reply turned REPLIED back into OPENED.
 *
 * Returns true when this call recorded the first open.
 */
export async function recordEmailOpen(
  where:
    | { id: string }
    | { providerMessageId: string; provider: string }
    | { rfcMessageId: string },
  at: Date = new Date(),
): Promise<boolean> {
  const opened = await prisma.$transaction(async (tx) => {
    // ACCEPTED only: a FAILED/UNCERTAIN claim row was never (provably)
    // delivered, so an open signal against it — a prefetch, a scanner, a
    // misattributed provider event — must not mint engagement history.
    const first = await tx.emailLog.updateMany({
      where: { ...where, openedAt: null, outcome: 'ACCEPTED' },
      data: { openedAt: at },
    })
    if (first.count === 0) return null

    await tx.emailLog.updateMany({
      where: { ...where, status: 'SENT', outcome: 'ACCEPTED' },
      data: { status: 'OPENED' },
    })

    const log = await tx.emailLog.findFirst({ where, select: {
      id: true, subject: true, campaignId: true, leadId: true,
      workspaceId: true, brandId: true, ownerId: true, sentById: true,
    } })
    if (log?.campaignId) {
      await tx.campaign.update({ where: { id: log.campaignId }, data: { opened: { increment: 1 } } })
    }
    return log
  })

  if (!opened) return false
  // Outside the transaction on purpose: telling someone about the open must
  // never roll back the record of it, and must never hold the row lock while a
  // second write happens.
  await notifyOwnerOfOpen(opened, at)
  return true
}

/**
 * Tells whoever sent the message that it was read.
 *
 * Only ever fired from the first open (see above), so a campaign produces one
 * notification per recipient rather than one per image load. The dedupe key is
 * the email itself, so a pixel and a provider webhook reporting the same open
 * cannot produce two.
 *
 * Failures here are swallowed: the open is already recorded, and the tracking
 * pixel must still return an image.
 */
async function notifyOwnerOfOpen(
  log: {
    id: string
    subject: string
    leadId: string | null
    workspaceId: string | null
    brandId: string | null
    ownerId: string | null
    sentById: string | null
  },
  at: Date,
): Promise<void> {
  const userId = log.ownerId ?? log.sentById
  // Legacy rows predate the workspace and owner columns; there is nobody to
  // notify, and the open itself is already recorded.
  if (!userId || !log.workspaceId) return
  const workspaceId = log.workspaceId

  try {
    const [lead, workspace] = await Promise.all([
      log.leadId
        ? prisma.lead.findUnique({ where: { id: log.leadId }, select: { firstName: true, lastName: true, email: true } })
        : null,
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } }),
    ])

    const who = lead ? leadDisplayName(lead) : 'A lead'
    await notifyUser({
      workspaceId,
      brandId: log.brandId,
      userId,
      type: 'EMAIL_OPENED',
      severity: 'SUCCESS',
      title: `${who} opened your email`,
      message: `"${log.subject}" was opened at ${formatOpenedAt(at, workspace?.timezone)}.`,
      href: log.leadId ? `/leads/${log.leadId}` : null,
      // One per email, whichever signal reported the open first.
      dedupeKey: `email_opened:${log.id}`,
    })
  } catch (error) {
    console.error('[emails:notifyOwnerOfOpen]', error instanceof Error ? error.message : error)
  }
}

/** The open time in the workspace's own timezone, e.g. "16 Sep, 14:05". */
function formatOpenedAt(at: Date, timezone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      timeZone: timezone || 'UTC',
    }).format(at)
  } catch {
    // An unrecognised stored timezone must not cost us the notification.
    return at.toISOString()
  }
}

export async function markEmailOpened(id: string) {
  try {
    return (await recordEmailOpen({ id })) ? 1 : 0
  } catch (error) {
    console.error('[emails:markEmailOpened]', error)
    return 0
  }
}

/**
 * Records a reply against a delivered log. Conditional throughout: only an
 * ACCEPTED log in SENT/OPENED/CLICKED can move to REPLIED, so a BOUNCED or
 * FAILED log, or an UNCERTAIN claim row, is never overwritten. First reply
 * wins for `repliedAt`; a reply also implies an open. Kept for internal
 * callers — the manual status API no longer exposes REPLIED.
 */
export async function markEmailReplied(id: string) {
  try {
    const now = new Date()
    const eligible = {
      id,
      outcome: 'ACCEPTED' as const,
      status: { in: ['SENT', 'OPENED', 'CLICKED'] as Array<'SENT' | 'OPENED' | 'CLICKED'> },
    }
    await prisma.emailLog.updateMany({
      where: { ...eligible, repliedAt: null },
      data: { repliedAt: now },
    })
    await prisma.emailLog.updateMany({
      where: { ...eligible, openedAt: null },
      data: { openedAt: now },
    })
    const { count } = await prisma.emailLog.updateMany({
      where: eligible,
      data: { status: 'REPLIED' },
    })
    if (count === 0) return null
    return await prisma.emailLog.findUnique({ where: { id } })
  } catch (error) {
    console.error('[emails:markEmailReplied]', error)
    return null
  }
}

/**
 * Records that a tracked link was clicked — the click twin of
 * `recordEmailOpen`, with the same rules:
 *
 *   - **The first click wins.** `clickedAt` is set only while it is null, so
 *     repeat clicks (and mail-scanner re-checks) change nothing.
 *   - **Status is never downgraded.** It moves to CLICKED only from SENT
 *     or OPENED (there is no DELIVERED status; a delivered email stays
 *     SENT, matching the provider webhook). An email already REPLIED or
 *     BOUNCED keeps that status; the click is still recorded in
 *     `clickedAt`.
 *   - **A click implies an open.** If the pixel never loaded (images blocked)
 *     `openedAt` is filled in too, and the campaign's `opened` counter moves
 *     with it, so open rate never reads lower than click rate.
 *
 * Returns true when this call recorded the first click.
 */
export async function recordEmailClick(
  where: { id: string } | { rfcMessageId: string },
  at: Date = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // ACCEPTED only, as in recordEmailOpen: no engagement timestamps on
    // FAILED/UNCERTAIN claim rows.
    const first = await tx.emailLog.updateMany({
      where: { ...where, clickedAt: null, outcome: 'ACCEPTED' },
      data: { clickedAt: at },
    })
    if (first.count === 0) return false

    await tx.emailLog.updateMany({
      where: { ...where, status: { in: ['SENT', 'OPENED'] }, outcome: 'ACCEPTED' },
      data: { status: 'CLICKED' },
    })

    const opened = await tx.emailLog.updateMany({
      where: { ...where, openedAt: null, outcome: 'ACCEPTED' },
      data: { openedAt: at },
    })
    if (opened.count > 0) {
      const log = await tx.emailLog.findFirst({ where, select: { campaignId: true } })
      if (log?.campaignId) {
        await tx.campaign.update({ where: { id: log.campaignId }, data: { opened: { increment: 1 } } })
      }
    }
    return true
  })
}

export async function markEmailClicked(id: string) {
  try {
    return (await recordEmailClick({ id })) ? 1 : 0
  } catch (error) {
    console.error('[emails:markEmailClicked]', error)
    return 0
  }
}

/**
 * Marks a log bounced, conditionally: only from SCHEDULED/SENT/OPENED and
 * never over an UNCERTAIN outcome, so REPLIED/CLICKED engagement history
 * and unresolved sends are never overwritten by a late bounce signal.
 */
export async function markEmailBounced(id: string) {
  try {
    const { count } = await prisma.emailLog.updateMany({
      where: {
        id,
        status: { in: ['SCHEDULED', 'SENT', 'OPENED'] },
        outcome: { not: 'UNCERTAIN' },
      },
      data: { status: 'BOUNCED', bouncedAt: new Date() },
    })
    if (count === 0) return null
    return await prisma.emailLog.findUnique({ where: { id } })
  } catch (error) {
    console.error('[emails:markEmailBounced]', error)
    return null
  }
}

/**
 * Marks a log failed, conditionally: only from SCHEDULED/SENT/OPENED and
 * never over an UNCERTAIN outcome — an unresolved send must be reconciled,
 * not declared failed (which would make it retry-eligible). REPLIED/CLICKED
 * history likewise stands.
 */
export async function markEmailFailed(id: string) {
  try {
    const { count } = await prisma.emailLog.updateMany({
      where: {
        id,
        status: { in: ['SCHEDULED', 'SENT', 'OPENED'] },
        outcome: { not: 'UNCERTAIN' },
      },
      data: { status: 'FAILED' },
    })
    if (count === 0) return null
    return await prisma.emailLog.findUnique({ where: { id } })
  } catch (error) {
    console.error('[emails:markEmailFailed]', error)
    return null
  }
}

export async function markEmailOpenedByProviderMessageId(providerMessageId: string) {
  const normalized = normalizeProviderMessageId(providerMessageId)
  if (!normalized) return

  try {
    // C-09: one transaction, so concurrent deliveries of the same event cannot
    // increment the campaign counter twice. See `recordEmailOpen`.
    // Provider-scoped: this is the Resend webhook's entry point, and a
    // provider message id is only meaningful with its provider — a Gmail
    // log that happens to carry the same string must never match.
    await recordEmailOpen({ providerMessageId: normalized, provider: 'resend' })
  } catch (error) {
    console.error('[emails:markEmailOpenedByProviderMessageId]', error)
  }
}
