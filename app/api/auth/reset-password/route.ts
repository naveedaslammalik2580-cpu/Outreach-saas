import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { hashPassword } from '@/lib/auth/password'
import { applySecurityHeaders } from '@/lib/security/headers'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'
import { hashAuthToken } from '@/lib/auth/tokenHash'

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

    // Hash before the transaction: bcrypt is slow and must not hold a lock.
    const passwordHash = await hashPassword(newPassword)
    const revokedAt = new Date()

    // The token is consumed by a *conditional* update rather than a read
    // followed by a write. Two concurrent submissions of the same token cannot
    // both succeed: the first clears resetToken, so the second matches nothing.
    const applied = await prisma.$transaction(async (tx) => {
      const consumed = await tx.user.updateMany({
        where: {
          resetToken: hashAuthToken(token),
          resetTokenExpiry: { gt: revokedAt },
        },
        data: {
          passwordHash,
          resetToken: null,
          resetTokenExpiry: null,
          // Bumping the generation is what invalidates every earlier
          // credential, regardless of when in the second it was minted.
          sessionVersion: { increment: 1 },
          // Informational only; never used to authorize.
          sessionsValidFrom: revokedAt,
        },
      })
      if (consumed.count !== 1) return null

      const owner = await tx.user.findFirst({
        where: { passwordHash, sessionsValidFrom: revokedAt },
        select: { id: true },
      })
      if (!owner) return null

      // Existing refresh sessions die with the old password, in the same
      // transaction, so a concurrent refresh cannot slip a survivor through.
      await tx.refreshToken.deleteMany({ where: { userId: owner.id } })
      return owner.id
    })

    if (!applied) {
      // One generic message for an unknown, already-used or expired token —
      // distinguishing them would leak whether a token ever existed.
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid or expired reset token' }, { status: 400 }),
      )
    }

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
