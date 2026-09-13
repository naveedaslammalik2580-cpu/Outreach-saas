import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'
import { resolveTargetOwner } from '@/lib/server/authz'
import { requireBrandAccess } from '@/lib/server/brandAccess'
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

    // The brand is required and checked before any address is returned: the
    // duplicate hint is per brand, and returning another brand's addresses
    // would leak the shape of a pipeline the caller may not be able to see.
    const access = await requireBrandAccess(actor, str(body, 'brandId'))
    if (!access.ok) return access.error

    const context = await importContext({
      workspaceId: actor.workspaceId,
      brandId: access.value.id,
      targetOwnerId: target.ownerId,
      isAdmin: actor.isAdmin,
    })
    return successResponse({ ...context, targetUserId: target.ownerId, brandId: access.value.id })
  })(request)
}
