import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { prisma, markEmailOpened, markEmailClicked } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { z } from 'zod'

// Manual status assignment is limited to engagement signals a person can
// legitimately assert. REPLIED/BOUNCED/FAILED are delivery facts owned by
// the reply pipeline, provider webhooks and dispatch — letting a caller
// stamp them by hand falsified history and could resurrect or bury sends.
const statusSchema = z.object({
  status: z.enum(['OPENED', 'CLICKED']),
})

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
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
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      switch (parsed.data.status) {
        case 'OPENED': await markEmailOpened(params.id); break
        case 'CLICKED': await markEmailClicked(params.id); break
      }

      return successResponse({ ok: true })
    } catch {
      return errorResponse('Failed to update email status', 500)
    }
  })(request)
}
