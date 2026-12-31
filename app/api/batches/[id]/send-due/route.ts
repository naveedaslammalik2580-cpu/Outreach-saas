import type { NextRequest, NextResponse } from 'next/server'
import { BatchState } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { sendDueForBatch } from '@/lib/server/worker'
import { EMAIL_DELIVERY_DISABLED_MESSAGE, isEmailDeliveryEnabled } from '@/lib/safety/controls'

/**
 * Sends this batch's due sequence steps now.
 *
 * The manual path for follow-ups: it works with `BACKGROUND_JOBS_ENABLED=false`
 * because nothing runs in the background — the request does the work and
 * answers with a summary. Only the owner can trigger delivery.
 * Every per-send check lives in `sendDueForBatch`, which uses
 * the worker's own pipeline.
 *
 * Answers `{ sent, failed, skipped, uncertain, remaining, dueRemaining }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')

    // Refused up front, not per step: inside the pipeline a disabled provider
    // would be recorded as a failed send and mark every due step FAILED.
    if (!isEmailDeliveryEnabled()) return errorResponse(EMAIL_DELIVERY_DISABLED_MESSAGE, 503)

    if (batch.state !== BatchState.SCHEDULED && batch.state !== BatchState.SENDING) {
      return errorResponse('Only an approved, scheduled batch that is not paused can send.', 409)
    }

    if (actor.userId !== batch.ownerId) return errorResponse('Only the Gmail owner can send this batch.', 403)

    const result = await sendDueForBatch({
      batchId: batch.id,
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
    })
    return successResponse(result)
  })(request)
}
