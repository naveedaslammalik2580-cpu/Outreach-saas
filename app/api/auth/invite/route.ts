import { NextRequest, NextResponse } from 'next/server'
import { previewInvite } from '@/lib/db/invites'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { getClientIp } from '@/lib/api/request'

export const dynamic = 'force-dynamic'

/**
 * What the accept page shows before the invitee sets a password: the invited
 * address, workspace and role. Possession of the token is the credential, so
 * this is public — and rate-limited, with one generic refusal for unknown,
 * expired, revoked and used tokens alike.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const rl = await consumeRateLimit('auth', getClientIp(request))
    if (!rl.allowed) {
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(Math.ceil(rl.msBeforeNext / 1000)))
      return applySecurityHeaders(res)
    }

    const token = request.nextUrl.searchParams.get('token') ?? ''
    const preview = await previewInvite(token)
    if (!preview) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: 'This invite link is invalid or has expired' },
          { status: 400 },
        ),
      )
    }
    return applySecurityHeaders(NextResponse.json(preview))
  } catch (error) {
    console.error('[auth:invite:preview]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
