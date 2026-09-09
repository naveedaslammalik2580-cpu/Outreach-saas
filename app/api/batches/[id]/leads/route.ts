import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, strArray, serviceError } from '@/lib/server/route'
import { canAccessRecord } from '@/lib/server/authz'
import { addRecipients, loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'

/**
 * Enrols additional leads.
 *
 * Only while the batch is still editable: appending to an approved or
 * scheduled batch would send those people content nobody reviewed for them.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch(params.id, actor.workspaceId)
    if (!batch || !canAccessRecord(actor, batch)) return notFoundResponse('Batch')

    const body = await readJson(req)
    const result = await addRecipients(batch, strArray(body, 'leadIds'))
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
