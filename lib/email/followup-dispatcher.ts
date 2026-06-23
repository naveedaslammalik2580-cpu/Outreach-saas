import { prisma } from '@/lib/db/client'
import { sendEmail } from './sender'

export type FollowUpDispatchResult = {
  total: number
  sent: number
  skipped: number
  failed: number
}

export async function dispatchDueFollowUps(workspaceId: string): Promise<FollowUpDispatchResult> {
  const result = { total: 0, sent: 0, skipped: 0, failed: 0 }

  const dueFollowUps = await prisma.followUp.findMany({
    where: {
      done: false,
      scheduledAt: { lte: new Date() },
      user: { workspaceId },
    },
    include: {
      lead: true,
      user: true,
      sequence: true,
    },
  })

  result.total = dueFollowUps.length
  if (result.total === 0) return result

  for (const followUp of dueFollowUps) {
    const lead = followUp.lead

    if (lead.unsubscribed) {
      result.skipped++
      await prisma.followUp.update({
        where: { id: followUp.id },
        data: { done: true, completedAt: new Date() },
      })
      continue
    }

    const subject =
      followUp.sequence?.subject ?? `Following up — ${lead.company}`
    const body =
      followUp.sequence?.body ??
      `Hi ${lead.firstName},\n\nJust following up on my previous email.\n\nBest,\n${followUp.user.name}`

    const senderAccount = await prisma.senderAccount.findFirst({
      where: { ownerId: followUp.userId, isActive: true },
    })

    if (!senderAccount) {
      console.warn(
        `[followup-dispatcher] No active sender account for user ${followUp.userId}; ` +
        `follow-up ${followUp.id} stays pending until one is added.`,
      )
      result.skipped++
      continue
    }

    const sendResult = await sendEmail({
      to: lead.email,
      senderAccountId: senderAccount.id,
      subject,
      body,
      leadId: lead.id,
      sentById: followUp.userId,
    })

    if (sendResult.success) {
      result.sent++
      await prisma.followUp.update({
        where: { id: followUp.id },
        data: { done: true, completedAt: new Date() },
      })
    } else {
      result.failed++
    }
  }

  return result
}
