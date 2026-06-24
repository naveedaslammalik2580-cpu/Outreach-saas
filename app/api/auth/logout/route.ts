import { NextRequest, NextResponse } from 'next/server'
import { deleteRefreshToken } from '@/lib/auth/session'
import { applySecurityHeaders } from '@/lib/security/headers'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rawToken = request.cookies.get('refresh_token')?.value
    if (rawToken) {
      await deleteRefreshToken(rawToken)
    }

    const response = NextResponse.json({ message: 'Logged out successfully' })
    response.cookies.set('refresh_token', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 0,
      path: '/',
    })
    response.cookies.set('access_token', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 0,
      path: '/',
    })
    response.cookies.set('csrf_token', '', {
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 0,
      path: '/',
    })

    // M-03: apply security headers consistently on all auth responses
    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:logout]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
