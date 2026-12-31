import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/db/client'
import { withActor, readJson, str } from '@/lib/server/route'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { errorResponse, successResponse } from '@/lib/api/response'
import { isBackgroundJobsEnabled, isEmailDeliveryEnabled } from '@/lib/safety/controls'
import { scheduledReason, workerStatus } from '@/lib/server/scheduleStatus'
import { futureTime } from '@/lib/server/scheduledMail'

export const dynamic = 'force-dynamic'

async function handle(request: NextRequest) {
  return withActor(async (req, actor) => {
    const brandIds = scopedBrandIds(await resolveBrandContext(actor, req.url))
    const scope = {
      workspaceId: actor.workspaceId, ownerId: actor.userId, brandId: { in: brandIds },
      source: 'MANUAL' as const, batchId: null, idempotencyKey: { startsWith: 'scheduled:' },
    }
    if (req.method === 'GET') {
      const page = Math.max(1, Math.min(10000, Number.parseInt(new URL(req.url).searchParams.get('page') ?? '1') || 1))
      const where = { ...scope, state: { in: ['PENDING', 'CLAIMED', 'FAILED', 'UNCERTAIN', 'CANCELLED'] as import('@prisma/client').WorkItemState[] } }
      const items = await prisma.sendWorkItem.findMany({
        where, orderBy: [{ state: 'asc' }, { runAfter: 'asc' }, { id: 'asc' }],
        take: 21, skip: (page - 1) * 20,
        select: {
          id: true, subject: true, runAfter: true, state: true, attempts: true, lastError: true,
          lead: { select: { email: true, ownerId: true } }, senderAccount: { select: { email: true, ownerId: true } },
        },
      })
      const tick = await prisma.jobLock.findUnique({
        where: { name: 'sequence-worker' }, select: { lockedAt: true, expiresAt: true, lockedBy: true },
      }).catch(() => null)
      const now = Date.now()
      const worker = isBackgroundJobsEnabled() && isEmailDeliveryEnabled() ? workerStatus(tick, now) : 'disabled'
      return successResponse({ worker, lastCheck: tick?.lockedAt ?? null, more: items.length > 20, items: items.slice(0, 20).map(item => ({
        id: item.id, state: item.state, subject: item.subject, runAfter: item.runAfter,
        to: item.lead.ownerId === actor.userId ? item.lead.email : 'Recipient reassigned',
        from: item.senderAccount?.ownerId === actor.userId ? item.senderAccount.email : 'Mailbox unavailable',
        reason: scheduledReason(item.state, item.lastError),
        overdueMinutes: item.state === 'PENDING' ? Math.max(0, Math.floor((now - item.runAfter.getTime()) / 60000)) : 0,
        deferred: !!item.lastError || item.attempts > 0,
      })) })
    }
    const body = await readJson(req)
    const id = str(body, 'id')
    if (!id) return errorResponse('Select an email.')
    const runAfter = futureTime(body.scheduledAt)
    if (req.method === 'PATCH' && !runAfter) return errorResponse('Choose a future date and time.')
    const changed = await prisma.sendWorkItem.updateMany({
      where: { ...scope, id, state: 'PENDING', ...(req.method === 'PATCH' ? { attempts: 0, lastError: null } : {}) },
      data: req.method === 'DELETE' ? { state: 'CANCELLED', lastError: 'USER_CANCELLED' } : { runAfter: runAfter! },
    })
    if (changed.count !== 1) return errorResponse('This email changed or is already processing. Refresh the list.', 409)
    return successResponse({ id })
  })(request)
}

export const GET = handle
export const DELETE = handle
export const PATCH = handle
