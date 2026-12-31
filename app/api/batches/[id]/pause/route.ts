import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'
import { pauseBatch } from '@/lib/server/batches'

/**
 * Pauses a running batch and cancels its queued work.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    const result = await pauseBatch(batch)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
