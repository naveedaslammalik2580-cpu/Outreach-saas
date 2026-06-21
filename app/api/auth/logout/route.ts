import { NextRequest, NextResponse } from 'next/server'
import { deleteRefreshToken } from '@/lib/auth/session'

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

    return response
  } catch (error) {
    console.error('[auth:logout]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
