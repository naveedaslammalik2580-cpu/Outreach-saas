import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createLeadSchema } from '@/lib/api/validation'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import type { Prisma } from '@prisma/client'

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  )
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const ip = getClientIp(request)
      const rl = await consumeRateLimit('api', ip)
      if (!rl.allowed) {
        const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
        const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
        res.headers.set('Retry-After', String(retryAfter))
        return applySecurityHeaders(res)
      }

      const body = (await request.json()) as { leads?: unknown[] }

      if (!Array.isArray(body.leads)) {
        return applySecurityHeaders(errorResponse('leads must be an array'))
      }
      if (body.leads.length === 0) {
        return applySecurityHeaders(errorResponse('No leads provided'))
      }
      if (body.leads.length > 500) {
        return applySecurityHeaders(errorResponse('Maximum 500 leads per import'))
      }

      const existing = await prisma.lead.findMany({
        where: { workspaceId: ctx.workspaceId },
        select: { email: true },
      })
      const existingEmails = new Set(existing.map((l) => l.email.toLowerCase()))

      const toCreate: Prisma.LeadCreateManyInput[] = []
      let skipped = 0
      let errors = 0

      for (const row of body.leads) {
        const parsed = createLeadSchema.safeParse(row)
        if (!parsed.success) {
          errors++
          continue
        }
        const email = parsed.data.email.toLowerCase()
        if (existingEmails.has(email)) {
          skipped++
          continue
        }
        existingEmails.add(email)
        toCreate.push({
          ...parsed.data,
          ownerId: ctx.userId,
          workspaceId: ctx.workspaceId,
        })
      }

      if (toCreate.length > 0) {
        await prisma.lead.createMany({ data: toCreate })
      }

      return applySecurityHeaders(
        successResponse({ imported: toCreate.length, skipped, errors }, 201),
      )
    } catch {
      return applySecurityHeaders(errorResponse('Failed to import leads', 500))
    }
  })(request)
}
