import { prisma } from '@/lib/db/client'
import { parseFromHeader } from '@/lib/email/fromAddress'
import { inboundReplyAddress } from '@/lib/email/replyAddress'
import { copyConnections } from './replyTracking'

export type CopyInput = {
  emailLogId: string
  emailId: string
  fromEmail: string
  bodyText: string
}

// Optional, best-effort copies never control whether a reply stops outreach.
// The webhook supplies neither the destination nor the sending identity.
export async function forwardReplyCopy(input: CopyInput): Promise<'skipped' | 'accepted' | 'failed'> {
  const ids = copyConnections()
  if (!ids.length || !input.bodyText.trim() || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.emailId)) return 'skipped'
  try {
    const origin = await prisma.emailLog.findFirst({
      where: { id: input.emailLogId, provider: 'gmail', outcome: 'ACCEPTED' },
      select: {
        from: true, ownerId: true, workspaceId: true, brandId: true, senderAccountId: true,
        lead: { select: { ownerId: true, workspaceId: true } },
      },
    })
    if (!origin?.from || !origin.workspaceId || !origin.ownerId || !origin.senderAccountId ||
        origin.lead.ownerId !== origin.ownerId || origin.lead.workspaceId !== origin.workspaceId) return 'skipped'

    const { workspaceId, ownerId, senderAccountId, brandId } = origin
    const mailbox = await prisma.mailboxConnection.findFirst({
      where: {
        id: { in: ids }, workspaceId, ownerId, senderAccountId, provider: 'GMAIL', status: 'CONNECTED',
        senderAccount: { workspaceId, ownerId, brandId, isActive: true },
      },
      select: { email: true },
    })
    const to = mailbox?.email.trim().toLowerCase()
    if (!to || !/^[^\s,;<>@]+@[^\s,;<>@]+$/.test(to) ||
        to !== parseFromHeader(origin.from).email.toLowerCase() ||
        to === input.fromEmail.toLowerCase() ||
        to.split('@')[1] === inboundReplyAddress()?.toLowerCase().split('@')[1]) return 'skipped'

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'reply-copy-' + input.emailId,
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL, to: [to],
        subject: 'New reply in Tetramagnet',
        text: [
          'This is a copy. Respond from Replies in Tetramagnet.',
          'From: ' + input.fromEmail, '', input.bodyText.slice(0, 20000),
        ].join('\n'),
        headers: { 'Auto-Submitted': 'auto-generated' },
      }),
    })
    return response.ok ? 'accepted' : 'failed'
  } catch {
    return 'failed'
  }
}
