import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSequenceById, updateSequence, deleteSequence } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateSequenceSchema } from '@/lib/api/validation'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const sequence = await getSequenceById(params.id, ctx.workspaceId)
      if (!sequence) return notFoundResponse('Sequence')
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
      const existing = await getSequenceById(params.id, ctx.workspaceId)
      if (!existing) return notFoundResponse('Sequence')

      const body: unknown = await request.json()
      const parsed = updateSequenceSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const sequence = await updateSequence(params.id, parsed.data)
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
      const existing = await getSequenceById(params.id, ctx.workspaceId)
      if (!existing) return notFoundResponse('Sequence')

      await deleteSequence(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete sequence', 500)
    }
  })(request)
}
