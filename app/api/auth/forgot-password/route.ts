import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { sendPasswordResetEmail } from '@/lib/email/transactional'
import { appBaseUrl } from '@/lib/config/appUrl'
import { getClientIp } from '@/lib/utils/request'
import crypto from 'crypto'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const ip = getClientIp(request)
    const rl = await consumeRateLimit('password-reset', ip)
    if (!rl.allowed) {
      const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(retryAfter))
      return applySecurityHeaders(res)
    }

    const body = (await request.json()) as { email?: string }
    const { email } = body

    if (!email) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Email is required' }, { status: 400 }),
      )
    }

    const user = await getUserByEmail(email)

    if (!user) {
      // Same response regardless — do not reveal if email exists
      return applySecurityHeaders(
        NextResponse.json({ message: 'Reset token generated', resetUrl: null }),
      )
    }

    const token = crypto.randomBytes(32).toString('hex')
    const expiry = new Date(Date.now() + 60 * 60 * 1000)

    await prisma.user.update({
      where: { id: user.id },
      data: { resetToken: token, resetTokenExpiry: expiry },
    })

    // `appBaseUrl` warns when NEXT_PUBLIC_APP_URL is unset, rather than mailing
    // a localhost link that works nowhere but the server.
    const fullResetUrl = `${appBaseUrl()}/reset-password?token=${token}`

    // The answer to the browser is the same either way — revealing a failure
    // here would reveal that the address exists — so a failure that is only
    // visible in the log must be unmistakable when someone reads it.
    try {
      const sent = await sendPasswordResetEmail({ to: user.email, resetUrl: fullResetUrl, name: user.name })
      if (!sent) {
        // M-04: never log the reset URL or the address — the URL is a valid
        // credential. The transactional module has already logged the reason.
        console.error('[auth:forgot-password] reset email was NOT delivered; see [transactional:send] above')
      }
    } catch (emailErr) {
      console.error('[auth:forgot-password] email delivery failed:', emailErr)
    }

    return applySecurityHeaders(
      NextResponse.json({ message: 'Reset token generated' }),
    )
  } catch (error) {
    console.error('[auth:forgot-password]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
