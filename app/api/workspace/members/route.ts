import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getAllUsers, getUserById } from '@/lib/db/users'
import { memberBrandIdsByUser } from '@/lib/db/brands'
import {
  successResponse,
  errorResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import { Role } from '@/lib/db/types'

export const dynamic = 'force-dynamic'

/**
 * The member list. Adding a member is no longer done here: the admin used to
 * set the new member's password directly, which meant the admin knew every
 * member's credential. Members now join by invite — see
 * `app/api/workspace/invites/route.ts` — and set their own password.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      const users = await getAllUsers(actor.workspaceId)
      if (!users) return errorResponse('Failed to fetch members', 500)

      // One membership query for the whole list, not one per member.
      const brandIds = await memberBrandIdsByUser(actor.workspaceId, users.map((u) => u.id))
      return successResponse(users.map((user) => ({ ...user, brandIds: brandIds.get(user.id) ?? [] })))
    } catch {
      return errorResponse('Failed to fetch members', 500)
    }
  })(request)
}
