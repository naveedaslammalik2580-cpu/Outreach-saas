import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSenderAccountsPage, createSenderAccount, SenderSignatureError } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createSenderAccountSchema } from '@/lib/api/validation'
import { resolveActor } from '@/lib/server/authz'
import { isDatabaseUnavailable, withDatabaseRetry } from '@/lib/db/availability'
import {
  requireBrandAccess,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)

      // Every sender on the caller's brands, whoever created it: senders are
      // shared by brand. Admins hold every brand, so they see the workspace.
      const result = await withDatabaseRetry(() => getSenderAccountsPage(
        resolved.actor.workspaceId,
        skip,
        limit,
        scopedBrandIds(brandCtx),
      ))
      if (!result) return errorResponse('Failed to fetch sender accounts', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch (error) {
      console.error('[api:sender-accounts]', error)
      if (isDatabaseUnavailable(error)) return errorResponse('Sender accounts are temporarily unavailable. Please try again shortly.', 503)
      return errorResponse('Failed to fetch sender accounts', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      // Owning a sending identity is not an administrative act: a member sends
      // as themselves. The gate is brand access rather than role — the brand
      // must be one they are assigned to and still active — and the row is
      // stamped with their own id, so a member can neither reach outside their
      // brands nor create a sender for another person.
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const body: unknown = await request.json()
      const parsed = createSenderAccountSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // A sender speaks for exactly one brand, and the brand is stored rather
      // than inferred from the address: two brands may share a domain, and one
      // brand may use several.
      const access = await requireBrandAccess(resolved.actor, parsed.data.brandId, {
        requireActive: true,
      })
      if (!access.ok) return access.error

      const account = await createSenderAccount({
        ...parsed.data,
        brandId: access.value.id,
        ownerId: resolved.actor.userId,
        workspaceId: resolved.actor.workspaceId,
      })

      return successResponse(account, 201)
    } catch (error) {
      if (error instanceof SenderSignatureError) return errorResponse(error.message, 404)
      return errorResponse('Failed to create sender account', 500)
    }
  })(request)
}
