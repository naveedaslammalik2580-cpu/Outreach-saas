import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { listAssignedSenders } from '@/lib/server/senderPolicy'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch, enqueueDueWork } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'
import { prisma } from '@/lib/db/client'
import { BatchState } from '@prisma/client'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch(params.id, actor.workspaceId)
    // A batch that exists but belongs to somebody else reads as 404, so a
    // member cannot probe for other people's batches.
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    return successResponse(await serializeBatch(batch))
  })(request)
}

/** Edits schedule, name or sender while the batch is still editable. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch(params.id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')

    if (batch.state === BatchState.COMPLETED || batch.state === BatchState.CANCELLED) {
      return serviceError({ status: 409, error: 'This batch has already finished.' })
    }

    const body = await readJson(req)
    const name = str(body, 'name')
    const scheduledAt = str(body, 'scheduledAt')
    const senderAccountId = str(body, 'senderAccountId')

    if (senderAccountId) {
      const choices = await listAssignedSenders(batch.ownerId, batch.workspaceId, batch.brandId, actor.userId)
      if (!choices.some(s => s.id === senderAccountId)) {
        return serviceError({ status: 422, error: 'Choose your connected Gmail mailbox for this brand.' })
      }
    }

    let scheduled: Date | null | undefined
    if (scheduledAt !== undefined) {
      const parsed = new Date(scheduledAt)
      if (Number.isNaN(parsed.getTime())) {
        return serviceError({ status: 400, error: 'scheduledAt is not a valid date.' })
      }
      scheduled = parsed
    }

    await prisma.outreachBatch.update({
      where: { id: batch.id },
      data: {
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(scheduled !== undefined ? { scheduledAt: scheduled } : {}),
        ...(senderAccountId !== undefined ? { senderAccountId, senderBrandId: senderAccountId ? batch.brandId : null } : {}),
      },
    })

    const updated = await loadBatch(batch.id, actor.workspaceId)
    if (!updated) return notFoundResponse('Batch')

    // Editing a scheduled batch may make work due; enqueueDueWork is a no-op
    // when the content no longer matches what was approved.
    await enqueueDueWork(updated)

    return successResponse(await serializeBatch(updated))
  })(request)
}
