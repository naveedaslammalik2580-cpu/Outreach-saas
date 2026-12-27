import type { NextRequest, NextResponse } from 'next/server'
import { BatchState, Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { withActor, readJson, str, strArray, serviceError } from '@/lib/server/route'
import { ownershipScope, resolveTargetOwner } from '@/lib/server/authz'
import {
  requireBrandAccess,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'
import { createBatch } from '@/lib/server/batches'
import { createSerializeContext, serializeBatch } from '@/lib/server/batchSerializer'

export const dynamic = 'force-dynamic'

/** Batches the caller may see: their own, or the whole workspace for an admin. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const params = new URL(req.url).searchParams
    const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get('limit') ?? '20', 10) || 20))
    const stateFilter = params.get('state')
    const requestedUser = params.get('userId')

    // A member asking for another user's batches is refused, not quietly scoped.
    if (requestedUser && requestedUser !== actor.userId && !actor.isAdmin) {
      return errorResponse('Forbidden', 403)
    }

    // Brand scope and owner scope are applied together: `ownershipScope`
    // narrows to the caller's own rows, and the brand filter narrows to the
    // brands they may work in. An empty accessible set matches nothing.
    const brandCtx = await resolveBrandContext(actor, req.url)

    const where: Prisma.OutreachBatchWhereInput = {
      ...(ownershipScope(actor) as Prisma.OutreachBatchWhereInput),
      brandId: { in: scopedBrandIds(brandCtx) },
      ...(requestedUser ? { ownerId: requestedUser } : {}),
      ...(stateFilter && stateFilter in BatchState
        ? { state: stateFilter as BatchState }
        : {}),
    }
    // Performance needs only labels, without recipient lists or per-batch quota queries.
    if (params.get('view') === 'options') {
      const items = await prisma.outreachBatch.findMany({
        where, select: { id: true, name: true }, orderBy: { createdAt: 'desc' },
      })
      return successResponse({ items })
    }

    const [rows, total] = await Promise.all([
      prisma.outreachBatch.findMany({
        where,
        include: {
          steps: { orderBy: { stepNumber: 'asc' } },
          recipients: { include: { steps: { orderBy: { stepNumber: 'asc' } } } },
          senderAccount: {
            select: { id: true, name: true, email: true, isActive: true, dailyLimit: true, warmupStatus: true, mailboxConnection: { select: { status: true } } },
          },
          owner: { select: { id: true, name: true, defaultSenderAccountId: true } },
          brand: { select: { id: true, name: true, slug: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.outreachBatch.count({ where }),
    ])

    // One context for the whole page: identical per-owner/sender/brand lookups
    // run once rather than once per batch. The approval check is skipped: no
    // list view shows it, and `GET /api/batches/[id]` still computes it.
    const ctx = createSerializeContext()
    const items = await Promise.all(rows.map((row) => serializeBatch(row, ctx, { approvalCheck: false })))
    return successResponse({
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    })
  })(request)
}

/** Creates a batch from leads belonging to the target owner. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const body = await readJson(req)

    // ownerId is caller-supplied, so it is validated rather than trusted.
    const target = await resolveTargetOwner(actor, str(body, 'ownerId'))
    if ('error' in target) return target.error

    // So is brandId. An archived brand cannot start new outreach.
    const access = await requireBrandAccess(actor, str(body, 'brandId'), { requireActive: true })
    if (!access.ok) return access.error

    const result = await createBatch({
      workspaceId: actor.workspaceId,
      brandId: access.value.id,
      ownerId: target.ownerId,
      createdById: actor.userId,
      name: str(body, 'name') ?? '',
      leadIds: strArray(body, 'leadIds'),
    })
    if (!result.ok) return serviceError(result)

    return successResponse(await serializeBatch(result.value), 201)
  })(request)
}
