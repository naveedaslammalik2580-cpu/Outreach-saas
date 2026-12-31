import type { NextRequest, NextResponse } from 'next/server'
import { parseWindow } from '@/lib/time/sendWindow'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError, readJson } from '@/lib/server/route'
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
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    const body = await readJson(req)
    const window = parseWindow(body.sendWindow)
    if (body.sendWindow != null && !window) return errorResponse('Select at least one day and an end time after the start time.')
    const result = await approveBatch(batch, actor.userId, body.sendWindow === undefined ? undefined : window)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
