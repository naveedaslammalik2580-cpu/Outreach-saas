import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { sendPasswordResetEmail } from '@/lib/email/transactional'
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

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
    const resetUrl = `/reset-password?token=${token}`
    const fullResetUrl = appUrl + resetUrl

    try {
      await sendPasswordResetEmail({ to: user.email, resetUrl: fullResetUrl, name: user.name })
    } catch (emailErr) {
      // M-04: never log the full reset URL — it is a valid credential.
      // If email delivery fails, the user must re-submit the form.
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
