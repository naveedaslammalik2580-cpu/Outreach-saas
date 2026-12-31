import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'
import { changeSender } from '@/lib/server/batches'

/**
 * Switches the sending account, always by explicit user choice.
 *
 * Senders are never rotated automatically, and historical attribution on
 * already-sent messages is left untouched.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId')
    if (!senderAccountId) {
      return serviceError({ status: 400, error: 'senderAccountId is required.' })
    }
    const result = await changeSender(batch, senderAccountId, actor.userId)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
