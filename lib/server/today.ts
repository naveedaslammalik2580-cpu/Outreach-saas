import { prisma } from '@/lib/db/client'
import { resolveScheduleZone } from '@/lib/time/zoned'
import type { Actor } from './authz'
import { effectiveSenderDailyLimit, readSenderUsage, workspaceDay } from './quota'

export async function getToday(actor: Actor, brandIds: string[], now = new Date()) {
  const { workspaceId, userId: ownerId } = actor
  const brandId = { in: brandIds }
  const mine = { workspaceId, brandId, ownerId }
  const week = new Date(now.getTime() - 7 * 86400_000)
  const cutoff = new Date(now.getTime() - 5 * 60_000)
  const manual = {
    ...mine, source: 'MANUAL', batchId: null, state: 'PENDING',
    idempotencyKey: { startsWith: 'scheduled:' },
  } as const
  // Tasks follow the same team scope as MyTasksPanel. Mailbox data stays personal.
  const tasks = { brandId, done: false, lead: actor.isAdmin ? { workspaceId } : { workspaceId, ownerId } }
  const sent = { ...mine, outcome: 'ACCEPTED', provider: 'gmail' } as const
  const [workspace, account, senders, leads, last, emails, replies, due, delayed, scheduled, batches, drafts] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } }),
    prisma.user.findFirst({ where: { id: ownerId, workspaceId }, select: { defaultSenderAccountId: true } }),
    prisma.senderAccount.findMany({
      where: { ...mine, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true, warmupStatus: true, dailyLimit: true, mailboxConnection: { select: { status: true, ownerId: true } } },
    }),
    prisma.lead.count({ where: mine }),
    prisma.emailLog.findFirst({ where: sent, select: { id: true } }),
    prisma.emailLog.count({ where: { ...sent, createdAt: { gte: week } } }),
    prisma.leadReply.count({ where: { workspaceId, brandId, lead: { ownerId }, receivedAt: { gte: week } } }),
    prisma.followUp.count({ where: { ...tasks, scheduledAt: { lte: now } } }),
    prisma.sendWorkItem.count({ where: { ...manual, runAfter: { lt: cutoff } } }),
    prisma.sendWorkItem.findMany({
      where: { ...manual, runAfter: { gte: cutoff } },
      select: { subject: true, runAfter: true, id: true }, orderBy: { runAfter: 'asc' }, take: 4,
    }),
    prisma.outreachBatch.findMany({
      where: { ...mine, state: 'SCHEDULED', scheduledAt: { not: null } },
      select: { name: true, scheduledAt: true, id: true }, orderBy: { scheduledAt: 'asc' }, take: 4,
    }),
    prisma.outreachBatch.count({ where: { ...mine, state: { in: ['DRAFT', 'READY_FOR_REVIEW'] } } }),
  ])
  const zone = resolveScheduleZone(workspace?.timezone, null)
  const connected = senders.filter(s => s.mailboxConnection?.ownerId === ownerId && s.mailboxConnection.status === 'CONNECTED')
  const sender = connected.find(s => s.id === account?.defaultSenderAccountId) ?? connected[0]
  const mailbox = sender ? {
    email: sender.email,
    ...await readSenderUsage({ workspaceId, senderAccountId: sender.id, day: workspaceDay(now, zone) }, effectiveSenderDailyLimit(sender)),
  } : null
  const upcoming = [
    ...scheduled.map(item => ({ id: item.id, title: item.subject, at: item.runAfter.toISOString(), batch: false })),
    ...batches.flatMap(item => item.scheduledAt ? [{ id: item.id, title: item.name, at: item.scheduledAt.toISOString(), batch: true }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 4)
  return {
    zone, asOf: now.toISOString(), mailbox, leads, emails, replies, due, delayed, upcoming, drafts,
    firstVisit: !last && !due && !delayed && !drafts && !upcoming.length && !replies,
  }
}
