import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

const secret = new TextEncoder().encode(process.env.JWT_ACCESS_SECRET ?? 'fallback-dev-secret')

export async function middleware(request: NextRequest) {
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
