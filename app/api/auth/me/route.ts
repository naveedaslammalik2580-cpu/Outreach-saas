import { NextRequest, NextResponse } from 'next/server'
import { withAuth, type AuthContext } from '@/lib/auth/withAuth'

export const dynamic = 'force-dynamic'

/**
 * The current user's profile.
 *
 * Answered from the row `withAuth` already read to authorize this request, so the
 * route costs one database round trip rather than two. The selected columns are
 * the same non-secret set `getUserById` returns, so the response shape is
 * unchanged.
 */
export const GET = withAuth(async (_request: NextRequest, context: AuthContext) => {
  try {
    const { account } = context
    return NextResponse.json({
      user: {
        id: account.id,
        email: account.email,
        name: account.name,
        role: account.role,
        workspaceId: account.workspaceId,
        emailVerified: account.emailVerified,
        sessionVersion: account.sessionVersion,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      },
    })
  } catch (error) {
    console.error('[auth:me]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})
