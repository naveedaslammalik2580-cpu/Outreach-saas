import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'
import { resolveTargetOwner } from '@/lib/server/authz'
import { importContext } from '@/lib/server/leadImport'

/**
 * Addresses the import wizard needs in order to classify rows.
 *
 * Returns addresses only, never lead records: an admin learns that another
 * member already holds an address without seeing that member's lead. A regular
 * member receives no cross-user information at all.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const body = await readJson(req)
    const target = await resolveTargetOwner(actor, str(body, 'targetUserId'))
    if ('error' in target) return target.error

    const context = await importContext({
      workspaceId: actor.workspaceId,
      targetOwnerId: target.ownerId,
      isAdmin: actor.isAdmin,
    })
    return successResponse({ ...context, targetUserId: target.ownerId })
  })(request)
}
