import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createLeadSchema } from '@/lib/api/validation'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import type { Prisma } from '@prisma/client'
import { resolveActor, resolveTargetOwner } from '@/lib/server/authz'
import { normalizeLeadEmail, ownerEmailSet } from '@/lib/server/leadEmail'

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  )
}

/** The optional admin-supplied target owner. Validated, never trusted. */
function bodyOwnerId(body: { targetUserId?: unknown }): string | undefined {
  return typeof body.targetUserId === 'string' ? body.targetUserId : undefined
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

      const body = (await request.json()) as { leads?: unknown[]; targetUserId?: unknown }

      if (!Array.isArray(body.leads)) {
        return applySecurityHeaders(errorResponse('leads must be an array'))
      }
      if (body.leads.length === 0) {
        return applySecurityHeaders(errorResponse('No leads provided'))
      }
      if (body.leads.length > 500) {
        return applySecurityHeaders(errorResponse('Maximum 500 leads per import'))
      }

      // A member may only import for themselves. An admin may name a target
      // owner, which is validated against their own workspace.
      const actor = await resolveActor(ctx)
      if ('error' in actor) return applySecurityHeaders(actor.error)
      const target = await resolveTargetOwner(actor.actor, bodyOwnerId(body))
      if ('error' in target) return applySecurityHeaders(target.error)

      // Duplicates are per owner, not per workspace: two members may each hold
      // the same address, but one member may not hold it twice.
      const ownerEmails = await ownerEmailSet(ctx.workspaceId, target.ownerId)

      const toCreate: Prisma.LeadCreateManyInput[] = []
      let duplicateForUser = 0
      let duplicateInFile = 0
      let errors = 0
      const seenInFile = new Set<string>()

      for (const row of body.leads) {
        const parsed = createLeadSchema.safeParse(row)
        if (!parsed.success) {
          errors++
          continue
        }
        const normalized = normalizeLeadEmail(parsed.data.email)
        if (seenInFile.has(normalized)) {
          duplicateInFile++
          continue
        }
        seenInFile.add(normalized)
        if (ownerEmails.has(normalized)) {
          duplicateForUser++
          continue
        }
        toCreate.push({
          ...parsed.data,
          normalizedEmail: normalized,
          ownerId: target.ownerId,
          workspaceId: ctx.workspaceId,
        })
      }

      if (toCreate.length > 0) {
        // skipDuplicates so a concurrent import racing on the same address
        // cannot fail the whole batch; the unique index is the final guard.
        await prisma.lead.createMany({ data: toCreate, skipDuplicates: true })
      }

      return applySecurityHeaders(
        successResponse(
          {
            imported: toCreate.length,
            skipped: duplicateForUser + duplicateInFile,
            duplicateForUser,
            duplicateInFile,
            errors,
            targetUserId: target.ownerId,
          },
          201,
        ),
      )
    } catch {
      return applySecurityHeaders(errorResponse('Failed to import leads', 500))
    }
  })(request)
}
