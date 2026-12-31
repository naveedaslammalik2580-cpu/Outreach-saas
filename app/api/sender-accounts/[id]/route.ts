import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSenderAccountById, updateSenderAccount, deleteSenderAccount, SenderSignatureError } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import {
  StaleMailboxConnectionError,
  currentMailboxVersion,
  disconnectGmail,
} from '@/lib/email/mailbox/gmail'
import { updateSenderAccountSchema } from '@/lib/api/validation'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const account = await getSenderAccountById(params.id)
      if (!account || account.workspaceId !== resolved.actor.workspaceId) return notFoundResponse('Sender account')
      // Reading needs brand access only — every member of the brand may use it.
      // Editing and deleting below stay with its creator or an admin.
      const access = await requireBrandAccess(resolved.actor, account.brandId)
      if (!access.ok) return notFoundResponse('Sender account')
      return successResponse(account)
    } catch {
      return errorResponse('Failed to fetch sender account', 500)
    }
  })(request)
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const existing = await getSenderAccountById(params.id)
      if (!existing) return notFoundResponse('Sender account')
      // `requireActive` on the edit path only: an archived brand keeps its
      // history readable but must not accept new work, and rewriting the copy
      // that goes out under its name is new work. Deleting stays available so an
      // archived brand's leftovers can still be cleared out.
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Sender account', {
        requireActive: true,
      })
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = updateSenderAccountSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      // Warmup promotion and raising the daily limit are admin decisions:
      // an owner must not self-promote COLD→WARM or lift their own cap
      // through the general edit endpoint (the warmup endpoint is admin-only).
      if (!resolved.actor.isAdmin) {
        if (parsed.data.warmupStatus !== undefined && parsed.data.warmupStatus !== existing.warmupStatus) {
          return errorResponse('Only an admin can change warmup status.', 403)
        }
        if (parsed.data.dailyLimit != null && parsed.data.dailyLimit > existing.dailyLimit) {
          return errorResponse('Only an admin can raise the daily sending limit.', 403)
        }
      }

      const account = await updateSenderAccount(params.id, parsed.data)
      if (!account) return notFoundResponse('Sender account')
      return successResponse(account)
    } catch (error) {
      if (error instanceof SenderSignatureError) return errorResponse(error.message, 404)
      return errorResponse('Failed to update sender account', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const existing = await getSenderAccountById(params.id)
      if (!existing) return notFoundResponse('Sender account')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Sender account')
      if (!access.ok) return access.error

      if (existing.mailboxConnection && existing.ownerId !== resolved.actor.userId) {
        return errorResponse('Only the mailbox owner can remove a Gmail sender.', 403)
      }
      let result = null
      if (existing.mailboxConnection) {
        try {
          result = await disconnectGmail({
            senderAccountId: existing.id,
            workspaceId: existing.workspaceId,
            ownerId: existing.ownerId,
            expectedVersion: await currentMailboxVersion(existing.id, existing.workspaceId),
          })
        } catch (error) {
          if (error instanceof StaleMailboxConnectionError) {
            return errorResponse('Sender changed. Refresh before deleting.', 409)
          }
          throw error
        }
      }
      const deleted = await deleteSenderAccount(params.id, resolved.actor.workspaceId)
      if (!deleted) return errorResponse('Failed to delete sender account. Refresh and check Gmail permissions.', 500)
      if (deleted.count !== 1) return errorResponse('Sender changed. Refresh before deleting.', 409)
      return successResponse({
        deleted: true,
        ...(result?.revokeError ? { warning: 'Google did not confirm revocation. Remove this app at myaccount.google.com/permissions.' } : {}),
      })
    } catch {
      return errorResponse('Failed to delete sender account', 500)
    }
  })(request)
}
