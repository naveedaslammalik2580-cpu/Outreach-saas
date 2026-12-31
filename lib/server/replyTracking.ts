import { prisma } from '@/lib/db/client'
import { extractReplyTokens, inboundReplyAddress } from '@/lib/email/replyAddress'
import { isTransactionalEmailEnabled } from '@/lib/safety/controls'
import type { Actor } from './authz'

export function trackingConfiguration() {
  const address = inboundReplyAddress()
  const valid = !!address && !address.includes('..') && !address.startsWith('.') && !address.includes('.@') && /^[a-z0-9._-]{1,47}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address)
  const signed = !!(process.env.RESEND_INBOUND_WEBHOOK_SECRET ?? process.env.RESEND_WEBHOOK_SECRET)?.trim()
  const readable = !!(process.env.RESEND_INBOUND_API_KEY?.trim() || process.env.RESEND_API_KEY?.trim())
  return { address: valid, signed, readable, configured: valid && signed && readable }
}

// A mailbox is enrolled explicitly by connection ID. No arbitrary destination.
export function copyConnections(): string[] {
  if (!trackingConfiguration().configured || process.env.REPLY_FORWARDING_ENABLED !== 'true' || !isTransactionalEmailEnabled() ||
      !process.env.RESEND_FROM_EMAIL?.trim() || !process.env.RESEND_API_KEY?.trim()) return []
  return (process.env.REPLY_FORWARDING_CONNECTION_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean)
}

type Issue = 'processing' | 'content' | 'copy'

// A webhook may have no workspace. Only attribute errors when a unique reply
// token identifies an outgoing message. Never return provider payloads to users.
export async function scopedIssue(issue: Issue, recipients: unknown[], logId?: string) {
  const tokens = extractReplyTokens(recipients)
  if (!logId && tokens.length !== 1) return issue
  const message = await prisma.emailLog.findFirst({
    where: logId ? { id: logId } : { replyToken: tokens[0]! },
    select: { workspaceId: true, ownerId: true },
  }).catch(() => null)
  return message?.workspaceId && message.ownerId
    ? ['inbound', message.workspaceId, message.ownerId, issue].join(':') : issue
}

export async function replyTrackingStatus(actor: Actor) {
  const { workspaceId, userId } = actor
  const ids = copyConnections()
  const prefix = actor.isAdmin ? 'inbound:' + workspaceId + ':' : 'inbound:' + workspaceId + ':' + userId + ':'
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const [failures, received, copies] = await Promise.all([
    prisma.webhookLog.findMany({
      where: { provider: 'resend-inbound', error: { startsWith: prefix }, receivedAt: { gte: since } },
      select: { error: true }, distinct: ['error'],
    }),
    prisma.leadReply.findFirst({
      where: { workspaceId, providerMessageId: { not: null }, emailLog: { ownerId: userId } },
      select: { receivedAt: true }, orderBy: { receivedAt: 'desc' },
    }),
    ids.length ? prisma.mailboxConnection.findMany({
      where: { workspaceId, ownerId: userId, id: { in: ids }, provider: 'GMAIL', status: 'CONNECTED' },
      select: { senderAccountId: true },
    }) : [],
  ])
  const issues = failures.map(row => row.error?.split(':').pop())
  return {
    ...trackingConfiguration(),
    processingFailed: issues.includes('processing'),
    contentFailed: issues.includes('content'),
    copyFailed: issues.includes('copy'),
    lastReceived: received?.receivedAt.toISOString() ?? null,
    copySenders: copies.map(row => row.senderAccountId),
  }
}
