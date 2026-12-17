import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSequenceById, updateSequence, deleteSequence } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateSequenceSchema } from '@/lib/api/validation'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const sequence = await getSequenceById(params.id, actor.workspaceId)
      if (!sequence || !(await requireBrandRecordAccess(actor, sequence.campaign, 'Sequence')).ok) return notFoundResponse('Sequence')
      return successResponse(sequence)
    } catch {
      return errorResponse('Failed to fetch sequence', 500)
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
      const { actor } = resolved
      const existing = await getSequenceById(params.id, actor.workspaceId)
      if (!existing || !(await requireBrandRecordAccess(actor, existing.campaign, 'Sequence', { requireActive: true })).ok) return notFoundResponse('Sequence')

      const body: unknown = await request.json()
      const parsed = updateSequenceSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const sequence = await updateSequence(params.id, parsed.data, actor)
      return successResponse(sequence)
    } catch {
      return errorResponse('Failed to update sequence', 500)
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
      const { actor } = resolved
      const existing = await getSequenceById(params.id, actor.workspaceId)
      if (!existing || !(await requireBrandRecordAccess(actor, existing.campaign, 'Sequence', { requireActive: true })).ok) return notFoundResponse('Sequence')

      await deleteSequence(params.id, actor)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete sequence', 500)
    }
  })(request)
}
