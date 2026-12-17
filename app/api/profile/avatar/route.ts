import type { NextRequest } from 'next/server'
import { withAuth, type AuthContext } from '@/lib/auth/withAuth'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { validateAvatarDataUrl } from '@/lib/server/avatar'

export const dynamic = 'force-dynamic'

/**
 * The signed-in user's own profile photo.
 *
 * GET    → { avatarUrl: string | null }
 * PUT    { dataUrl } → stores a validated PNG/JPEG data URL (≤ 2 MB)
 * DELETE → removes it
 *
 * Always the caller's own row, taken from the authenticated context — there is
 * no user id in the request to tamper with. Mutations are CSRF-checked by
 * `withAuth`. Kept out of `/api/auth/me` so the image never rides along with the
 * session check that every page load makes.
 */
export const GET = withAuth(async (_request: NextRequest, context: AuthContext) => {
  try {
    const row = await prisma.user.findUnique({ where: { id: context.userId }, select: { avatarUrl: true } })
    return successResponse({ avatarUrl: row?.avatarUrl ?? null })
  } catch (error) {
    console.error('[api:profile/avatar:get]', error)
    return errorResponse('Failed to load profile photo', 500)
  }
})

export const PUT = withAuth(async (request: NextRequest, context: AuthContext) => {
  try {
    const body = (await request.json().catch(() => null)) as { dataUrl?: unknown } | null
    const check = validateAvatarDataUrl(body?.dataUrl)
    if (!check.ok) return errorResponse(check.error, 400)

    await prisma.user.update({ where: { id: context.userId }, data: { avatarUrl: check.dataUrl } })
    return successResponse({ avatarUrl: check.dataUrl })
  } catch (error) {
    console.error('[api:profile/avatar:put]', error)
    return errorResponse('Failed to save profile photo', 500)
  }
})

export const DELETE = withAuth(async (_request: NextRequest, context: AuthContext) => {
  try {
    await prisma.user.update({ where: { id: context.userId }, data: { avatarUrl: null } })
    return successResponse({ avatarUrl: null })
  } catch (error) {
    console.error('[api:profile/avatar:delete]', error)
    return errorResponse('Failed to remove profile photo', 500)
  }
})
