import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, errorResponse, forbiddenResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'
import { resolveUncertainSend } from '@/lib/server/uncertain'
import { captureServerError } from '@/lib/observability/capture'

export const dynamic = 'force-dynamic'

/**
 * Manual reconciliation of one genuinely unresolved send (admin only).
 *
 * An actively sending claim is never resolvable here — see
 * lib/server/uncertain.ts. The operator must state, with an evidence note,
 * what the provider's own records prove. Settlement is transactional.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()
    const body = await readJson(req)
    const resolution = str(body, 'resolution')
    const note = str(body, 'note')?.trim()
    if (resolution !== 'ACCEPTED' && resolution !== 'NOT_SENT') {
      return errorResponse('resolution must be ACCEPTED or NOT_SENT')
    }
    if (!note || note.length < 10) {
      return errorResponse('An evidence note (at least 10 characters) is required.')
    }
    if (note.length > 2000) {
      return errorResponse('Evidence note is too long (2000 characters maximum).')
    }
    const providerMessageId = str(body, 'providerMessageId')?.trim() || null
    if (providerMessageId && providerMessageId.length > 200) {
      return errorResponse('providerMessageId is too long.')
    }

    let result
    try {
      result = await resolveUncertainSend({
        id: params.id,
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        resolution,
        note,
        providerMessageId,
      })
    } catch (error) {
      // The transaction rolled back; the send is still uncertain and the
      // resolution can be retried safely.
      captureServerError(error, { area: 'emails:uncertain:resolve', workspaceId: actor.workspaceId })
      return errorResponse('Resolution failed and was rolled back. The send is still awaiting reconciliation.', 500)
    }
    if (!result.ok) {
      if (result.reason === 'NOT_FOUND') return notFoundResponse('Email log')
      if (result.reason === 'ACTIVE_CLAIM') {
        return errorResponse(
          'This email is still being sent. It can only be reconciled if it remains unresolved.',
          409,
          'ACTIVE_SEND_CLAIM',
        )
      }
      return errorResponse('This send is not awaiting reconciliation.', 409)
    }
    return successResponse({ id: result.id, resolution: result.resolution })
  })(request)
}
