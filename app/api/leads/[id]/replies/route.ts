import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { getLeadReplies } from '@/lib/db/leadReplies'
import {
  successResponse,
  forbiddenResponse,
  notFoundResponse,
  errorResponse,
} from '@/lib/api/response'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    // ── HARD RULE: admin-only, server-enforced ─────────────────────────────
    // Fetch from DB — never trust the JWT alone for role, as it may be stale.
    const user = await getUserById(ctx.userId)
    if (!user || user.role !== 'ADMIN') {
      return forbiddenResponse()
    }

    // ── Workspace isolation ────────────────────────────────────────────────
    const lead = await prisma.lead.findUnique({
      where: { id: params.id },
      select: { workspaceId: true },
    })
    if (!lead) return notFoundResponse('Lead')
    if (lead.workspaceId !== ctx.workspaceId) return forbiddenResponse()

    // ── Return stored plain-text replies (newest first) ────────────────────
    try {
      const replies = await getLeadReplies(params.id)
      return successResponse(replies)
    } catch {
      return errorResponse('Failed to fetch replies', 500)
    }
  })(request)
}
