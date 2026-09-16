import { prisma } from '@/lib/db/client'
import { EmailSource } from '@prisma/client'
import { listAssignedSenders } from '@/lib/server/senderPolicy'
import { followUpIdempotencyKey, sendEmail } from './sender'

export type FollowUpDispatchResult = {
  total: number
  sent: number
  skipped: number
  failed: number
  /** Provider outcome unknown; the task is left open for reconciliation. */
  uncertain: number
}

const BATCH_SIZE = 50

export async function dispatchDueFollowUps(workspaceId: string): Promise<FollowUpDispatchResult> {
  const result: FollowUpDispatchResult = {
    total: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    uncertain: 0,
  }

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

  // H-08: no per-follow-up sender query — candidates are resolved once per
  // (user, brand) pair. Any active sender on the lead's brand the user is
  // assigned to is usable, preferring their configured default. Eligibility,
  // suppression and the shared daily counter are enforced again by the
  // dispatch service; this only picks a candidate.
  const uniqueUserIds = [...new Set(dueFollowUps.map((f) => f.userId))]
  const defaults = await prisma.user.findMany({
    where: { id: { in: uniqueUserIds } },
    select: { id: true, defaultSenderAccountId: true },
  })
  const defaultByUser = new Map(defaults.map((u) => [u.id, u.defaultSenderAccountId]))
  const senderByUserBrand = new Map<string, { id: string } | undefined>()
  for (const f of dueFollowUps) {
    const key = `${f.userId}:${f.lead.brandId}`
    if (senderByUserBrand.has(key)) continue
    const usable = (await listAssignedSenders(f.userId, workspaceId, f.lead.brandId)).filter((sa) => sa.isActive)
    senderByUserBrand.set(key, usable.find((sa) => sa.id === defaultByUser.get(f.userId)) ?? usable[0])
  }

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

    const senderAccount = senderByUserBrand.get(`${followUp.userId}:${lead.brandId}`)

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
      source: EmailSource.SEQUENCE_FOLLOWUP,
      // Deterministic per task, so a re-run cannot send it twice.
      idempotencyKey: followUpIdempotencyKey(followUp.id),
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
    } else if (sendResult.uncertain) {
      // The provider may have accepted it, so the task is deliberately left
      // open rather than closed or resent. It surfaces for reconciliation.
      result.uncertain++
      console.warn(
        `[followup-dispatcher] Uncertain provider outcome for followUp ${followUp.id}; ` +
          'left open for reconciliation rather than retried.',
      )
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
