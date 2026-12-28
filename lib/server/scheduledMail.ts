import { createHash } from 'crypto'
import { prisma } from '@/lib/db/client'
import { checkLeadSendable, checkSenderEligibility } from './senderPolicy'
import { principalBrandAccessWithin } from './brandAccess'

export function addressTag(email: string) {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
}

export function futureTime(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/.test(value)) return null
  const date = new Date(value)
  return date.getTime() > Date.now() && date.toISOString().slice(0, 16) === value.slice(0, 16) ? date : null
}

type Schedule = {
  workspaceId: string; brandId: string; leadId: string; ownerId: string; senderAccountId: string
  subject: string; body: string; runAfter: Date; operation: string
}

export async function scheduleManual(input: Schedule) {
  const { workspaceId, brandId, leadId, ownerId, senderAccountId, subject, body, runAfter, operation } = input
  const scope = { workspaceId, brandId, leadId, ownerId }
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } })
  if (!workspace || !await principalBrandAccessWithin(prisma, ownerId, workspaceId, brandId)) {
    return { error: 'This brand is unavailable.' }
  }
  const leadCheck = await checkLeadSendable(scope)
  if (!leadCheck.ok) return { error: leadCheck.message ?? 'This recipient is unavailable.' }
  const sender = await checkSenderEligibility({ ...scope, senderAccountId, timezone: workspace.timezone })
  if (!sender.ok && sender.reason !== 'SENDER_THRESHOLD_REACHED') return { error: sender.message ?? 'Check your mailbox.' }
  return prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Lead" WHERE "id" = ${leadId} AND "workspaceId" = ${workspaceId} FOR UPDATE`
    const lead = rows.length && await tx.lead.findFirst({
      where: { id: leadId, workspaceId, ownerId, brandId },
      select: { email: true, unsubscribed: true },
    })
    if (!lead || !lead.email || lead.unsubscribed) return { error: 'Recipient unavailable. Refresh the deal.' }
    const prefix = 'scheduled:' + operation + ':'
    const idempotencyKey = prefix + addressTag(lead.email)
    const previous = await tx.sendWorkItem.findFirst({
      where: { ...scope, idempotencyKey: { startsWith: prefix } },
    })
    if (previous) {
      if (previous.idempotencyKey === idempotencyKey && previous.state === 'PENDING' &&
          previous.senderAccountId === senderAccountId && previous.subject === subject &&
          previous.body === body && previous.runAfter.getTime() === runAfter.getTime()) return { id: previous.id }
      return { error: 'This request already exists. Check Scheduled before trying again.' }
    }
    const pending = await tx.sendWorkItem.findFirst({
      where: { ...scope, subject, body, source: 'MANUAL', state: { in: ['PENDING', 'CLAIMED'] } },
      select: { id: true },
    })
    const sent = await tx.emailLog.findFirst({ where: { ...scope, idempotencyKey: operation }, select: { id: true } })
    if (pending || sent) return { error: 'This email is already queued or processed. Check Scheduled.' }
    return tx.sendWorkItem.create({
      data: { ...scope, subject, body, senderAccountId, runAfter, idempotencyKey, source: 'MANUAL', state: 'PENDING' },
      select: { id: true },
    })
  }, { isolationLevel: 'ReadCommitted' })
}
