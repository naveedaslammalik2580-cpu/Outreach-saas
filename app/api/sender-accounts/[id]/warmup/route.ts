import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSenderAccountById, updateWarmupStatus } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import { z } from 'zod'
import { WarmupStatus } from '@/lib/db/types'

const warmupSchema = z.object({ status: z.nativeEnum(WarmupStatus) })

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const existing = await getSenderAccountById(params.id)
      if (!existing || existing.workspaceId !== ctx.workspaceId) {
        return notFoundResponse('Sender account')
      }
      // Brand access as well as workspace. An admin holds every brand in their
      // own workspace, so this changes nothing for them today; it is here so
      // the rule is stated in one form everywhere, and so a sender outside the
      // caller's reach answers 404 rather than 403 — the same convention every
      // other record follows, and the one that does not confirm existence.
      const access = await requireBrandAccess(resolved.actor, existing.brandId)
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = warmupSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      const account = await updateWarmupStatus(params.id, parsed.data.status)
      return successResponse(account)
    } catch {
      return errorResponse('Failed to update warmup status', 500)
    }
  })(request)
}
