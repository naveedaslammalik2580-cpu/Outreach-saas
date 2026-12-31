import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, strArray, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { excludeOverlaps, addRecipients, loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'

/**
 * Enrols additional leads.
 *
 * Only while the batch is still editable: appending to an approved or
 * scheduled batch would send those people content nobody reviewed for them.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')

    const body = await readJson(req)
    if (body.action === 'exclude-conflicts') {
      const excluded = await excludeOverlaps(batch, actor.userId, strArray(body, 'recipientIds'))
      if (!excluded.ok) return serviceError(excluded)
      return successResponse({ removed: excluded.value })
    }
    const result = await addRecipients(batch, strArray(body, 'leadIds'))
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
