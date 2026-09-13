import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, errorResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { confirmPreview } from '@/lib/server/leadImport'

/**
 * Creates the leads for a stored preview.
 *
 * Idempotent: confirming twice returns the first result rather than importing
 * again. Duplicates are re-checked against current state, because rows may have
 * been created by somebody else since the preview was produced.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const body = await readJson(req)
    const previewId = str(body, 'previewId')
    if (!previewId) return errorResponse('previewId is required')

    const result = await confirmPreview({
      previewId,
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
    })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value)
  })(request)
}
