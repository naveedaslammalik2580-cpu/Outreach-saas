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
export async function getLeadReplies(leadId: string, workspaceId: string): Promise<LeadReplyRow[]> {
  try {
    return await prisma.leadReply.findMany({
      where: { leadId, workspaceId },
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
