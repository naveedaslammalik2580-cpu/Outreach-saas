import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma, markEmailOpened, markEmailReplied, markEmailClicked, markEmailBounced, markEmailFailed } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { z } from 'zod'

const statusSchema = z.object({
  status: z.enum(['OPENED', 'REPLIED', 'CLICKED', 'BOUNCED', 'FAILED']),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await prisma.emailLog.findUnique({
        where: { id: params.id },
        select: { sentBy: { select: { workspaceId: true } } },
      })
      if (!existing) return notFoundResponse('Email log')
      if (existing.sentBy.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = statusSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      let updated
      switch (parsed.data.status) {
        case 'OPENED': updated = await markEmailOpened(params.id); break
        case 'REPLIED': updated = await markEmailReplied(params.id); break
        case 'CLICKED': updated = await markEmailClicked(params.id); break
        case 'BOUNCED': updated = await markEmailBounced(params.id); break
        case 'FAILED': updated = await markEmailFailed(params.id); break
      }

      return successResponse(updated)
    } catch {
      return errorResponse('Failed to update email status', 500)
    }
  })(request)
}
