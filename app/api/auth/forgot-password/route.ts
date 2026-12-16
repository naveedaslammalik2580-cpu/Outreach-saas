import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { consumeRateLimit, rateLimitEmailSubject } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { sendPasswordResetEmail } from '@/lib/email/transactional'
import { appBaseUrl } from '@/lib/config/appUrl'
import { getClientIp } from '@/lib/api/request'
import crypto from 'crypto'
import { hashAuthToken } from '@/lib/auth/tokenHash'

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

    // Per-account bucket alongside the per-IP one, so one mailbox cannot be
    // bombed with reset mail from rotating IPs. Keyed by the submitted
    // address whether or not it is registered, so the 429 enumerates nothing.
    const emailRl = await consumeRateLimit('password-reset-email', rateLimitEmailSubject(email))
    if (!emailRl.allowed) {
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(Math.ceil(emailRl.msBeforeNext / 1000)))
      return applySecurityHeaders(res)
    }

    const user = await getUserByEmail(email)

    if (!user) {
      // Byte-identical response to the known-email path below — same status,
      // same body, no resetUrl key. Dummy work keeps the timing shape close.
      hashAuthToken(crypto.randomBytes(32).toString('hex'))
      return applySecurityHeaders(
        NextResponse.json({ message: 'If that email is registered, a reset link has been sent.' }),
      )
    }

    const token = crypto.randomBytes(32).toString('hex')
    const expiry = new Date(Date.now() + 60 * 60 * 1000)

    await prisma.user.update({
      where: { id: user.id },
      data: { resetToken: hashAuthToken(token), resetTokenExpiry: expiry },
    })

    // `appBaseUrl` warns when NEXT_PUBLIC_APP_URL is unset, rather than mailing
    // a localhost link that works nowhere but the server.
    const fullResetUrl = `${appBaseUrl()}/reset-password?token=${token}`

    // The answer to the browser is the same either way — revealing a failure
    // here would reveal that the address exists — so a failure that is only
    // visible in the log must be unmistakable when someone reads it.
    // Not awaited: awaiting delivery made known emails measurably slower
    // than unknown ones, which enumerates accounts by timing.
    void sendPasswordResetEmail({ to: user.email, resetUrl: fullResetUrl, name: user.name })
      .then((sent) => {
        if (!sent) console.error('[auth:forgot-password] reset email was NOT delivered; see [transactional:send] above')
      })
      .catch((emailErr) => console.error('[auth:forgot-password] email delivery failed:', emailErr))

    return applySecurityHeaders(
      NextResponse.json({ message: 'If that email is registered, a reset link has been sent.' }),
    )
  } catch (error) {
    console.error('[auth:forgot-password]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
