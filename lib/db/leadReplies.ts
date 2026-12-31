import { prisma } from './client'

export interface LeadReplyRow {
  id: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: Date
  createdAt: Date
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
