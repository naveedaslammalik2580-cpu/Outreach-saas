import { prisma } from './client'
import type { Actor } from '@/lib/server/authz'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { normalizeProviderMessageId } from '@/lib/email/messageId'
import type { CreateEmailLogInput } from './types'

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

export async function getEmailLogsByCampaign(campaignId: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { campaignId },
      include: {
        lead: { select: { firstName: true, lastName: true, company: true } },
      },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsByCampaign]', error)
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

export async function createEmailLog(data: CreateEmailLogInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: data.leadId, workspaceId: actor.workspaceId } })
    if (!lead || !await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, lead.brandId)) return null
    const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId } })
    if (!principal || (principal.role !== 'ADMIN' && lead.ownerId !== principal.id)) return null
    if (lead.unsubscribed) throw new Error('Cannot send email to unsubscribed lead')
    if (data.senderAccountId && !await tx.senderAccount.findFirst({
      where: { id: data.senderAccountId, workspaceId: actor.workspaceId, brandId: lead.brandId, ownerId: lead.ownerId },
    })) return null
    if (data.campaignId && !await tx.campaign.findFirst({
      where: { id: data.campaignId, workspaceId: actor.workspaceId, brandId: lead.brandId, ownerId: lead.ownerId },
    })) return null
    return tx.emailLog.create({ data: {
      ...data, to: lead.email, brandId: lead.brandId, workspaceId: actor.workspaceId,
      ownerId: lead.ownerId, sentById: lead.ownerId,
      actingUserId: principal.id === lead.ownerId ? null : principal.id,
    } })
  })
}

/**
 * Records that an email was opened — the one path every open signal takes.
 *
 * Opens arrive from three places: our tracking pixel, the provider's own open
 * webhook (Brevo `opened` / `unique_opened`, Resend `email.opened`), and the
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
  where: { id: string } | { providerMessageId: string } | { rfcMessageId: string },
  at: Date = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const first = await tx.emailLog.updateMany({ where: { ...where, openedAt: null }, data: { openedAt: at } })
    if (first.count === 0) return false

    await tx.emailLog.updateMany({ where: { ...where, status: 'SENT' }, data: { status: 'OPENED' } })

    const log = await tx.emailLog.findFirst({ where, select: { campaignId: true } })
    if (log?.campaignId) {
      await tx.campaign.update({ where: { id: log.campaignId }, data: { opened: { increment: 1 } } })
    }
    return true
  })
}

export async function markEmailOpened(id: string) {
  try {
    return (await recordEmailOpen({ id })) ? 1 : 0
  } catch (error) {
    console.error('[emails:markEmailOpened]', error)
    return 0
  }
}

export async function markEmailReplied(id: string) {
  try {
    const existing = await prisma.emailLog.findUnique({
      where: { id },
      select: { openedAt: true },
    })
    if (!existing) return null

    return await prisma.emailLog.update({
      where: { id },
      data: {
        status: 'REPLIED',
        repliedAt: new Date(),
        openedAt: existing.openedAt ?? new Date(),
      },
    })
  } catch (error) {
    console.error('[emails:markEmailReplied]', error)
    return null
  }
}

export async function markEmailClicked(id: string) {
  try {
    const result = await prisma.emailLog.updateMany({
      where: { id, clickedAt: null },
      data: { status: 'CLICKED', clickedAt: new Date() },
    })
    return result.count
  } catch (error) {
    console.error('[emails:markEmailClicked]', error)
    return 0
  }
}

export async function markEmailBounced(id: string) {
  try {
    return await prisma.emailLog.update({
      where: { id },
      data: { status: 'BOUNCED', bouncedAt: new Date() },
    })
  } catch (error) {
    console.error('[emails:markEmailBounced]', error)
    return null
  }
}

export async function markEmailFailed(id: string) {
  try {
    return await prisma.emailLog.update({
      where: { id },
      data: { status: 'FAILED' },
    })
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
    await recordEmailOpen({ providerMessageId: normalized })
  } catch (error) {
    console.error('[emails:markEmailOpenedByProviderMessageId]', error)
  }
}
