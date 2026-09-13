import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'
import { approveBatch } from '@/lib/server/batches'

/**
 * Approves the sequence and queues the first step.
 *
 * Idempotent: approving an unchanged, already-approved batch returns the
 * same state without re-stamping the snapshot or notifying again.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch(params.id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    const result = await approveBatch(batch, actor.userId)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
