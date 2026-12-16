import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { applySecurityHeaders } from '@/lib/security/headers'
import { hashAuthToken } from '@/lib/auth/tokenHash'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const token = request.nextUrl.searchParams.get('token')
    if (!token) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Token is required' }, { status: 400 }),
      )
    }

    const user = await prisma.user.findFirst({ where: { verifyToken: hashAuthToken(token) } })

    if (!user) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid or expired verification token' }, { status: 400 }),
      )
    }

    if (!user.verifyTokenExpiry || user.verifyTokenExpiry < new Date()) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Verification token has expired' }, { status: 400 }),
      )
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: true, verifyToken: null, verifyTokenExpiry: null },
    })

    return applySecurityHeaders(
      NextResponse.json({ success: true, message: 'Email verified successfully' }),
    )
  } catch (error) {
    console.error('[auth:verify-email]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
