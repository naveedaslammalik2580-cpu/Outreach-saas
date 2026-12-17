/**
 * Reply handling: qualification, review state, and manually recorded replies.
 *
 * Three rules this module exists to keep honest:
 *
 *  - **Qualification is not a pipeline stage.** Judging a reply worthwhile says
 *    nothing about whether a meeting was booked, so it never writes `stage`.
 *  - **Marking handled sends nothing.** It records that a person reviewed the
 *    reply; it does not email, re-qualify, delete history or restart a sequence.
 *  - **A manual record is not a provider-confirmed reply.** It is stored with
 *    `source = MANUAL` and the acting user, and metrics count it separately.
 */
import { LeadQualification, ReplySource, Stage } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { leadDisplayName } from '@/lib/names/leadName'
import { stopSequencesForLead } from './batches'
import { notifyOwnerAndAdmins } from './notifications'
import {
  classifyInboundReply,
  senderMatchesLead,
  STAGES_BELOW_REPLIED,
} from './replyGuards'

export type ReplyResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

const fail = (status: number, error: string) => ({ ok: false as const, status, error })

/**
 * Sets the qualification of a lead.
 *
 * Deliberately touches nothing else — in particular not `stage`.
 */
export async function setQualification(input: {
  leadId: string
  workspaceId: string
  qualification: string
}): Promise<ReplyResult<{ id: string; qualification: LeadQualification; stage: Stage }>> {
  if (!(input.qualification in LeadQualification)) {
    return fail(400, 'qualification must be NOT_ASSESSED, QUALIFIED or NOT_QUALIFIED.')
  }

  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, workspaceId: input.workspaceId },
    select: { id: true, stage: true },
  })
  if (!lead) return fail(404, 'Lead not found')

  const updated = await prisma.lead.update({
    where: { id: lead.id },
    data: { qualification: input.qualification as LeadQualification },
    select: { id: true, qualification: true, stage: true },
  })
  return { ok: true, value: updated }
}

/**
 * Records that a person has dealt with the replies currently on a lead.
 *
 * Sends nothing and changes no other state. A reply that arrives afterwards
 * clears the flag again, so each new reply needs attention on its own.
 */
export async function markRepliesHandled(input: {
  leadId: string
  workspaceId: string
}): Promise<ReplyResult<{ id: string; replyHandled: boolean }>> {
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, workspaceId: input.workspaceId },
    select: { id: true },
  })
  if (!lead) return fail(404, 'Lead not found')

  const now = new Date()
  const [updated] = await prisma.$transaction([
    prisma.lead.update({
      where: { id: lead.id },
      data: { replyHandled: true },
      select: { id: true, replyHandled: true },
    }),
    prisma.leadReply.updateMany({
      where: { leadId: lead.id, handled: false },
      data: { handled: true, handledAt: now },
    }),
  ])
  return { ok: true, value: updated }
}

/** Puts a lead back in the needs-attention queue. */
export async function reopenReplies(input: {
  leadId: string
  workspaceId: string
}): Promise<ReplyResult<{ id: string; replyHandled: boolean }>> {
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, workspaceId: input.workspaceId },
    select: { id: true },
  })
  if (!lead) return fail(404, 'Lead not found')

  const updated = await prisma.lead.update({
    where: { id: lead.id },
    data: { replyHandled: false },
    select: { id: true, replyHandled: true },
  })
  return { ok: true, value: updated }
}

/**
 * Stops the lead's remaining outreach and notifies, for a recorded reply.
 *
 * Idempotent by construction: stopping already-stopped work cancels nothing
 * further, and both notifications carry dedupe keys. That is what lets a
 * redelivered webhook safely re-run this after a partial failure.
 */
async function stopAndNotifyProviderReply(
  input: {
    workspaceId: string
    brandId: string
    leadId: string
    providerMessageId: string
  },
  original: { ownerId: string | null; sentById: string; brandId: string },
): Promise<void> {
  const stopped = await stopSequencesForLead(input.leadId, input.workspaceId, 'LEAD_REPLIED')

  const lead = await prisma.lead.findUnique({
    where: { id: input.leadId },
    select: { ownerId: true, firstName: true, lastName: true, email: true, company: true },
  })
  if (lead) {
    await notifyOwnerAndAdmins({
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      ownerId: original.ownerId ?? original.sentById,
      type: 'NEW_REPLY',
      severity: 'SUCCESS',
      // A lead may have no name; the address stands in rather than a blank.
      title: `New reply from ${leadDisplayName(lead)}`,
      message: `${lead.company || 'This lead'} replied to your outreach.`,
      href: '/replies',
      dedupeKey: `reply:${input.providerMessageId}`,
    })
    if (stopped > 0) {
      await notifyOwnerAndAdmins({
        workspaceId: input.workspaceId,
        brandId: original.brandId,
        ownerId: original.ownerId ?? original.sentById,
        type: 'SEQUENCE_STOPPED_BY_REPLY',
        severity: 'SUCCESS',
        title: 'Sequence stopped after reply',
        message: `${stopped} remaining step${stopped === 1 ? '' : 's'} will not be sent.`,
        href: `/leads/${input.leadId}`,
        dedupeKey: `seq-stopped:${input.providerMessageId}`,
      })
    }
  }
}

/**
 * Registers a provider-confirmed reply.
 *
 * Called by the inbound webhook once it has resolved the event to a specific
 * `EmailLog` through provider identifiers. Stops the lead's remaining cold
 * outreach, because someone who answered should not keep receiving the
 * sequence.
 */
export async function recordProviderReply(input: {
  workspaceId: string
  /** Taken from the EmailLog this reply answers, never from the request. */
  brandId: string
  leadId: string
  emailLogId: string
  providerMessageId: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: Date
}): Promise<
  | { created: true }
  | {
      created: false
      reason:
        | 'duplicate'
        | 'duplicate-other-conversation'
        | 'original-not-found'
        | 'sender-mismatch'
        | 'auto-reply'
        | 'delivery-status'
    }
> {
  // Never trust a caller's tenant, lead or brand attribution, even when that
  // caller is the inbound webhook. The exact original message owns the reply.
  const original = await prisma.emailLog.findFirst({ where: {
    id: input.emailLogId, workspaceId: input.workspaceId, brandId: input.brandId, leadId: input.leadId,
  } })
  if (!original) return { created: false, reason: 'original-not-found' }

  // Deduplicated on the provider's own message id, so a redelivered webhook
  // does not create a second reply. It must still re-run the stop below:
  // the first attempt may have committed the reply and then failed while
  // stopping the sequence, and this redelivery is the only retry there is.
  // Returning early here used to leave the sequence sending to a lead who
  // had already answered. Notifications carry dedupe keys, so re-running
  // them cannot double-notify.
  const existing = await prisma.leadReply.findUnique({
    where: { providerMessageId: input.providerMessageId },
    select: { id: true, workspaceId: true, brandId: true, leadId: true, emailLogId: true },
  })
  if (existing) {
    if (
      existing.workspaceId !== input.workspaceId ||
      existing.brandId !== input.brandId ||
      existing.leadId !== input.leadId ||
      existing.emailLogId !== input.emailLogId
    ) {
      return { created: false, reason: 'duplicate-other-conversation' }
    }
    await stopAndNotifyProviderReply(input, original)
    return { created: false, reason: 'duplicate' }
  }

  // Defence in depth (finding #47), even though the inbound path checks
  // first: never record an auto-reply/DSN as a reply, and never accept a
  // sender who is neither the lead nor on the lead's company domain.
  const classification = classifyInboundReply({
    fromEmail: input.fromEmail,
    subject: input.subject,
    bodyText: input.bodyText,
  })
  if (classification !== 'human') {
    return { created: false, reason: classification }
  }
  const leadForSenderCheck = await prisma.lead.findUnique({
    where: { id: input.leadId },
    select: { email: true },
  })
  if (!leadForSenderCheck || !senderMatchesLead(input.fromEmail, leadForSenderCheck.email)) {
    return { created: false, reason: 'sender-mismatch' }
  }

  await prisma.$transaction([
    prisma.leadReply.create({
      data: {
        workspaceId: input.workspaceId,
        brandId: input.brandId,
        leadId: input.leadId,
        emailLogId: input.emailLogId,
        providerMessageId: input.providerMessageId,
        fromEmail: input.fromEmail,
        subject: input.subject,
        bodyText: input.bodyText,
        receivedAt: input.receivedAt,
        source: ReplySource.PROVIDER,
        handled: false,
      },
    }),
    // First reply wins for the timestamp; a bounced log keeps its status.
    prisma.emailLog.updateMany({
      where: { id: input.emailLogId, repliedAt: null, status: { not: 'BOUNCED' } },
      data: { repliedAt: input.receivedAt, status: 'REPLIED' },
    }),
    prisma.lead.update({
      where: { id: input.leadId },
      // A new reply always needs attention, even if an earlier one was handled.
      data: { replyHandled: false },
    }),
    // First reply wins: a later reply must not move the lead's repliedAt,
    // or first-reply ordering/metrics drift with every follow-up answer.
    prisma.lead.updateMany({
      where: {
        id: input.leadId,
        OR: [{ repliedAt: null }, { repliedAt: { gt: input.receivedAt } }],
      },
      data: { repliedAt: input.receivedAt },
    }),
    // Stage only ever moves forward to REPLIED — never MEETING/CLOSED back.
    prisma.lead.updateMany({
      where: { id: input.leadId, stage: { in: [...STAGES_BELOW_REPLIED] as Stage[] } },
      data: { stage: Stage.REPLIED },
    }),
  ])

  await stopAndNotifyProviderReply(input, original)

  return { created: true }
}

/**
 * Records a reply somebody received out of band.
 *
 * Clearly marked as manual so it is never presented — or counted — as a
 * provider-confirmed reply. It still stops cold outreach, because the person
 * has in fact answered.
 */
export async function recordExternalReply(input: {
  workspaceId: string
  leadId: string
  actorId: string
  actorName: string
  bodyText: string
  subject?: string | null
  receivedAt?: Date
}): Promise<ReplyResult<{ id: string; stoppedSteps: number }>> {
  if (!input.bodyText.trim()) return fail(400, 'A reply body is required.')

  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, workspaceId: input.workspaceId },
    select: {
      id: true,
      email: true,
      ownerId: true,
      brandId: true,
      firstName: true,
      lastName: true,
    },
  })
  if (!lead) return fail(404, 'Lead not found')

  // Anchor it to a real message we sent to this lead, so ownership of the
  // conversation stays exact even when two members own the same address.
  const original = await prisma.emailLog.findFirst({
    where: { leadId: lead.id, sentById: lead.ownerId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, subject: true },
  })

  const receivedAt = input.receivedAt ?? new Date()

  // Stop first, record second. There is no provider id to deduplicate a
  // manual reply on, so if recording committed and stopping then threw, a
  // retry would store the same reply twice. Stopping is idempotent, so
  // this order makes every failure retryable: a failed stop records
  // nothing, and a failed record can be retried with the stop already done.
  const stoppedSteps = await stopSequencesForLead(lead.id, input.workspaceId, 'LEAD_REPLIED')

  const [created] = await prisma.$transaction([
    prisma.leadReply.create({
      data: {
        workspaceId: input.workspaceId,
        // Taken from the lead, not from the caller: a manually recorded reply
        // belongs to whichever brand the relationship belongs to.
        brandId: lead.brandId,
        leadId: lead.id,
        emailLogId: original?.id ?? null,
        // No provider id: this was not confirmed by any provider.
        providerMessageId: null,
        fromEmail: lead.email,
        subject: input.subject ?? (original ? `Re: ${original.subject}` : null),
        bodyText: input.bodyText.trim(),
        receivedAt,
        source: ReplySource.MANUAL,
        recordedByUserId: input.actorId,
        handled: false,
      },
      select: { id: true },
    }),
    prisma.lead.update({
      where: { id: lead.id },
      data: { replyHandled: false },
    }),
    // First reply wins for repliedAt, as on the provider path.
    prisma.lead.updateMany({
      where: {
        id: lead.id,
        OR: [{ repliedAt: null }, { repliedAt: { gt: receivedAt } }],
      },
      data: { repliedAt: receivedAt },
    }),
    // Stage only ever moves forward to REPLIED — never MEETING/CLOSED back.
    prisma.lead.updateMany({
      where: { id: lead.id, stage: { in: [...STAGES_BELOW_REPLIED] as Stage[] } },
      data: { stage: Stage.REPLIED },
    }),
  ])

  await notifyOwnerAndAdmins({
    workspaceId: input.workspaceId,
    brandId: lead.brandId,
    ownerId: lead.ownerId,
    type: 'EXTERNAL_REPLY_RECORDED',
    severity: 'INFO',
    title: 'External reply recorded',
    message:
      `${input.actorName} recorded a reply from ${leadDisplayName(lead)}. ` +
      'It was not confirmed by the email provider.',
    href: '/replies',
    dedupeKey: `external-reply:${created.id}`,
  })

  return { ok: true, value: { id: created.id, stoppedSteps } }
}
