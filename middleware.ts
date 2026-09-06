import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

// H-04: never fall back to a hardcoded secret — a missing env var in production
// would silently accept any token signed with 'fallback-dev-secret'.
if (!process.env.JWT_ACCESS_SECRET) {
  throw new Error('JWT_ACCESS_SECRET environment variable is not set')
}
const secret = new TextEncoder().encode(process.env.JWT_ACCESS_SECRET)

export async function middleware(request: NextRequest) {
  // Development-only mock mode: the demo session lives in browser memory, so
  // there is no access_token cookie here to verify and every protected route
  // would otherwise bounce to /login. Both reads are build-time inlined, so
  // this is statically false in production and the guard below is unchanged.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.NEXT_PUBLIC_MOCK_MODE === 'true'
  ) {
    return NextResponse.next()
  }

  const { pathname } = request.nextUrl
  const token = request.cookies.get('access_token')?.value

  // For / and /login: redirect logged-in users to /dashboard
  if (pathname === '/' || pathname === '/login') {
    if (token) {
      try {
        await jwtVerify(token, secret)
        return NextResponse.redirect(new URL('/dashboard', request.url))
      } catch {
        // Invalid token — serve the page normally; cookies will be cleared on next protected route visit
      }
    }
    return NextResponse.next()
  }

  // All other matched routes are protected
  if (!token) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  try {
    await jwtVerify(token, secret)
    return NextResponse.next()
  } catch {
    const response = NextResponse.redirect(new URL('/login', request.url))
    response.cookies.delete('access_token')
    response.cookies.delete('refresh_token')
    return response
  }
}

export const config = {
  matcher: [
    '/',
    '/login',
    '/dashboard/:path*',
    '/leads/:path*',
    '/campaigns/:path*',
    '/followups/:path*',
    '/templates/:path*',
    '/sender-accounts/:path*',
    '/activity/:path*',
    '/settings/:path*',
    '/replies/:path*',
  ],
}
