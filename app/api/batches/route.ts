import type { NextRequest, NextResponse } from 'next/server'
import { BatchState, Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { withActor, readJson, str, strArray, serviceError } from '@/lib/server/route'
import { ownershipScope, resolveTargetOwner } from '@/lib/server/authz'
import { createBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'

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

    const where: Prisma.OutreachBatchWhereInput = {
      ...(ownershipScope(actor) as Prisma.OutreachBatchWhereInput),
      ...(requestedUser ? { ownerId: requestedUser } : {}),
      ...(stateFilter && stateFilter in BatchState
        ? { state: stateFilter as BatchState }
        : {}),
    }

    const [rows, total] = await Promise.all([
      prisma.outreachBatch.findMany({
        where,
        include: {
          steps: { orderBy: { stepNumber: 'asc' } },
          recipients: { include: { steps: { orderBy: { stepNumber: 'asc' } } } },
          senderAccount: { select: { id: true, name: true, email: true, isActive: true } },
          owner: { select: { id: true, name: true, defaultSenderAccountId: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.outreachBatch.count({ where }),
    ])

    const items = await Promise.all(rows.map(serializeBatch))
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

    const result = await createBatch({
      workspaceId: actor.workspaceId,
      ownerId: target.ownerId,
      createdById: actor.userId,
      name: str(body, 'name') ?? '',
      leadIds: strArray(body, 'leadIds'),
    })
    if (!result.ok) return serviceError(result)

    return successResponse(await serializeBatch(result.value), 201)
  })(request)
}
