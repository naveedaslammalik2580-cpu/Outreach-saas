import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { hashPassword } from '@/lib/auth/password'
import { deleteAllUserTokens } from '@/lib/auth/session'
import { applySecurityHeaders } from '@/lib/security/headers'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const body = (await request.json()) as { token?: string; newPassword?: string }
    const { token, newPassword } = body

    if (!token || !newPassword) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Token and newPassword are required' }, { status: 400 }),
      )
    }

    // M-05: enforce complexity via shared policy so rules stay consistent
    const policy = validatePasswordComplexity(newPassword)
    if (!policy.valid) {
      return applySecurityHeaders(
        NextResponse.json({ error: policy.message }, { status: 400 }),
      )
    }

    const user = await prisma.user.findFirst({
      where: { resetToken: token },
    })

    if (!user) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid or expired reset token' }, { status: 400 }),
      )
    }

    if (!user.resetTokenExpiry || user.resetTokenExpiry < new Date()) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Reset token has expired' }, { status: 400 }),
      )
    }

    const passwordHash = await hashPassword(newPassword)

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, resetToken: null, resetTokenExpiry: null },
    })

    await deleteAllUserTokens(user.id)

    return applySecurityHeaders(
      NextResponse.json({ message: 'Password reset successful' }),
    )
  } catch (error) {
    console.error('[auth:reset-password]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
