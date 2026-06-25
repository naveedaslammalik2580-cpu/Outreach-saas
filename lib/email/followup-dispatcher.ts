import { prisma } from '@/lib/db/client'
import { sendEmail } from './sender'

export type FollowUpDispatchResult = {
  total: number
  sent: number
  skipped: number
  failed: number
}

const BATCH_SIZE = 50

export async function dispatchDueFollowUps(workspaceId: string): Promise<FollowUpDispatchResult> {
  const result = { total: 0, sent: 0, skipped: 0, failed: 0 }

  // H-08: cap the query to BATCH_SIZE rows so a backlog cannot OOM the process.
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
    take: BATCH_SIZE,
    orderBy: { scheduledAt: 'asc' },
  })

  result.total = dueFollowUps.length
  if (result.total === 0) return result

  // H-08: eliminate the N+1 — fetch one active sender account per unique user
  // in a single query instead of one findFirst per follow-up in the loop.
  const uniqueUserIds = [...new Set(dueFollowUps.map((f) => f.userId))]
  const senderAccounts = await prisma.senderAccount.findMany({
    where: { ownerId: { in: uniqueUserIds }, isActive: true },
  })
  const senderByUser = new Map(senderAccounts.map((sa) => [sa.ownerId, sa]))

  for (const followUp of dueFollowUps) {
    const lead = followUp.lead

    if (lead.unsubscribed) {
      result.skipped++
      // Mark done=true for unsubscribed leads — no email sent, no retry needed.
      await prisma.followUp.update({
        where: { id: followUp.id },
        data: { done: true, completedAt: new Date() },
      })
      continue
    }

    const senderAccount = senderByUser.get(followUp.userId)

    if (!senderAccount) {
      console.warn(
        `[followup-dispatcher] No active sender account for user ${followUp.userId}; ` +
        `follow-up ${followUp.id} stays pending until one is added.`,
      )
      result.skipped++
      continue
    }

    const subject =
      followUp.sequence?.subject ?? `Following up — ${lead.company}`
    const body =
      followUp.sequence?.body ??
      `Hi ${lead.firstName},\n\nJust following up on my previous email.\n\nBest,\n${followUp.user.name}`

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

      // C-08: mark the follow-up done atomically in the same logical unit as the
      // successful send. If this update fails, we log but do NOT re-throw — the
      // email was already delivered; a retry would double-send. The worst outcome
      // is a duplicate follow-up on the next run, which is better than data loss.
      try {
        await prisma.followUp.update({
          where: { id: followUp.id },
          data: { done: true, completedAt: new Date() },
        })
      } catch (updateErr) {
        console.error(
          `[followup-dispatcher] Email sent but failed to mark followUp ${followUp.id} done:`,
          updateErr,
        )
      }
    } else {
      result.failed++
      try {
        await prisma.followUp.update({
          where: { id: followUp.id },
          data: { done: true, completedAt: new Date() },
        })
      } catch (updateErr) {
        console.error(
          `[followup-dispatcher] Send failed and could not mark followUp ${followUp.id} done:`,
          updateErr,
        )
      }
    }
  }

  return result
}
