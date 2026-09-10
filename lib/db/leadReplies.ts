import { prisma } from './client'

export interface LeadReplyRow {
  id: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: Date
  createdAt: Date
}

interface CreateLeadReplyInput {
  workspaceId: string
  /** The brand the original message was sent as. */
  brandId: string
  leadId: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: Date
  providerMessageId: string
}

/**
 * Upsert a LeadReply row idempotently.
 * If the same providerMessageId arrives twice (webhook retry), the existing
 * row is returned unchanged — no duplicate is created.
 */
export async function createLeadReplyIdempotent(
  input: CreateLeadReplyInput,
): Promise<void> {
  try {
    await prisma.leadReply.upsert({
      where: { providerMessageId: input.providerMessageId },
      create: {
        workspaceId: input.workspaceId,
        brandId: input.brandId,
        leadId: input.leadId,
        fromEmail: input.fromEmail,
        subject: input.subject,
        bodyText: input.bodyText,
        receivedAt: input.receivedAt,
        providerMessageId: input.providerMessageId,
      },
      update: {}, // already stored — no-op
    })
  } catch (err) {
    console.error('[leadReplies:createLeadReplyIdempotent]', err)
    // Non-fatal: flag (markLeadReplied) already fired; body storage is best-effort
  }
}

/**
 * Fetch all stored reply bodies for a given lead, newest first.
 * Call only after workspace and lead ownership authorization.
 */
export async function getLeadReplies(leadId: string, workspaceId: string, ownerId?: string): Promise<LeadReplyRow[]> {
  try {
    const logs = ownerId ? await prisma.emailLog.findMany({ where: {
      leadId, workspaceId, OR: [{ ownerId }, { ownerId: null, sentById: ownerId }],
    }, select: { id: true } }) : []
    return await prisma.leadReply.findMany({
      where: { leadId, workspaceId, ...(ownerId ? { OR: [
        { emailLogId: { in: logs.map(log => log.id) } },
        { emailLogId: null, source: 'MANUAL' as const },
      ] } : {}) },
      orderBy: { receivedAt: 'desc' },
      select: {
        id: true,
        fromEmail: true,
        subject: true,
        bodyText: true,
        receivedAt: true,
        createdAt: true,
      },
    })
  } catch (err) {
    console.error('[leadReplies:getLeadReplies]', err)
    throw err
  }
}
