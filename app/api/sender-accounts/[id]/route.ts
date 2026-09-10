import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSenderAccountById, updateSenderAccount, deleteSenderAccount, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateSenderAccountSchema } from '@/lib/api/validation'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const account = await getSenderAccountById(params.id)
      if (!account) return notFoundResponse('Sender account')
      const access = await requireBrandRecordAccess(resolved.actor, account, 'Sender account')
      if (!access.ok) return access.error
      return successResponse(account)
    } catch {
      return errorResponse('Failed to fetch sender account', 500)
    }
  })(request)
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role !== Role.ADMIN) return forbiddenResponse()

      const existing = await getSenderAccountById(params.id)
      if (!existing) return notFoundResponse('Sender account')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Sender account')
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = updateSenderAccountSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const account = await updateSenderAccount(params.id, parsed.data)
      return successResponse(account)
    } catch {
      return errorResponse('Failed to update sender account', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role !== Role.ADMIN) return forbiddenResponse()

      const existing = await getSenderAccountById(params.id)
      if (!existing) return notFoundResponse('Sender account')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Sender account')
      if (!access.ok) return access.error

      await deleteSenderAccount(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete sender account', 500)
    }
  })(request)
}
