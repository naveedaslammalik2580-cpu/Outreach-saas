import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { prisma, markEmailOpened, markEmailReplied, markEmailClicked, markEmailBounced, markEmailFailed } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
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
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await prisma.emailLog.findUnique({
        where: { id: params.id },
        select: { brandId: true, workspaceId: true, ownerId: true, sentById: true, sentBy: { select: { workspaceId: true } } },
      })
      if (!existing) return notFoundResponse('Email log')
      if (!(await requireBrandRecordAccess(resolved.actor, { ...existing, ownerId: existing.ownerId ?? existing.sentById }, 'Email log')).ok) return notFoundResponse('Email log')

      const body: unknown = await request.json()
      const parsed = statusSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      switch (parsed.data.status) {
        case 'OPENED': await markEmailOpened(params.id); break
        case 'REPLIED': await markEmailReplied(params.id); break
        case 'CLICKED': await markEmailClicked(params.id); break
        case 'BOUNCED': await markEmailBounced(params.id); break
        case 'FAILED': await markEmailFailed(params.id); break
      }

      return successResponse({ ok: true })
    } catch {
      return errorResponse('Failed to update email status', 500)
    }
  })(request)
}
