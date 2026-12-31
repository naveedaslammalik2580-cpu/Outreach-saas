import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse, errorResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'
import { resumeBatch } from '@/lib/server/batches'

/**
 * Resumes a paused batch.
 *
 * Always an explicit action: a daily reset never lifts a pause on its own.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    if (actor.userId !== batch.ownerId) return errorResponse('Only the Gmail owner can resume this batch.', 403)
    const result = await resumeBatch(batch)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
