import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma } from '@/lib/db/client'
import { errorResponse } from '@/lib/api/response'
import { applySecurityHeaders } from '@/lib/security/headers'
import { resolveActor } from '@/lib/server/authz'
import { listAccessibleBrandIds, ownerFilter } from '@/lib/server/brandAccess'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved

      // The checklist counts only what this person can actually see. Counting
      // the whole workspace would tell a member that leads and templates exist
      // in brands they have no access to, and would tick their onboarding off
      // on somebody else's work.
      const brandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
      const ownerId = ownerFilter(actor)
      const scope = {
        workspaceId: ctx.workspaceId,
        brandId: { in: brandIds },
        ...(ownerId ? { ownerId } : {}),
      }

      const [user, senderCount, leadCount, templateCount, campaignCount, emailCount] =
        await Promise.all([
          prisma.user.findUnique({
            where: { id: ctx.userId },
            select: { emailVerified: true },
          }),
          prisma.senderAccount.count({ where: scope }),
          prisma.lead.count({ where: scope }),
          prisma.emailTemplate.count({ where: scope }),
          prisma.campaign.count({ where: scope }),
          prisma.emailLog.count({
            where: { sentById: ctx.userId, brandId: { in: brandIds } },
          }),
        ])

      const steps = [
        { key: 'email_verified', label: 'Verify your email', done: user?.emailVerified ?? false, href: null },
        { key: 'sender_account', label: 'Add a sender account', done: senderCount > 0, href: '/sender-accounts' },
        { key: 'first_lead', label: 'Add your first lead', done: leadCount > 0, href: '/leads' },
        { key: 'first_template', label: 'Create an email template', done: templateCount > 0, href: '/templates' },
        { key: 'first_campaign', label: 'Create a campaign', done: campaignCount > 0, href: '/campaigns' },
        { key: 'first_email', label: 'Send your first email', done: emailCount > 0, href: '/campaigns' },
      ]

      const res = NextResponse.json({ success: true, data: steps })
      res.headers.set('Cache-Control', 'private, max-age=60')
      return applySecurityHeaders(res)
    } catch {
      return applySecurityHeaders(errorResponse('Failed to fetch onboarding status', 500))
    }
  })(request)
}
