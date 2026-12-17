import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

// H-04: never fall back to a hardcoded secret — a missing env var in production
// would silently accept any token signed with 'fallback-dev-secret'.
if (!process.env.JWT_ACCESS_SECRET) {
  throw new Error('JWT_ACCESS_SECRET environment variable is not set')
}
const secret = new TextEncoder().encode(process.env.JWT_ACCESS_SECRET)

// The refresh secret is read too, so an expired access token can be told apart
// from an absent session without a database round trip at the edge.
if (!process.env.JWT_REFRESH_SECRET) {
  throw new Error('JWT_REFRESH_SECRET environment variable is not set')
}
const refreshSecret = new TextEncoder().encode(process.env.JWT_REFRESH_SECRET)

/**
 * Whether a refresh token is present, correctly signed and unexpired.
 *
 * Signature and expiry only — revocation and `sessionVersion` live in the
 * database, which the edge runtime cannot reach. This is deliberately just a
 * cheap "is it worth letting the app try to refresh?" check; `/api/auth/refresh`
 * still makes the real decision, and every API route re-authorises on its own.
 */
async function hasRenewableSession(request: NextRequest): Promise<boolean> {
  const refresh = request.cookies.get('refresh_token')?.value
  if (!refresh) return false
  try {
    await jwtVerify(refresh, refreshSecret)
    return true
  } catch {
    return false
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  const token = request.cookies.get('access_token')?.value

  // The landing page is public to everyone, signed in or not. It used to send a
  // signed-in visitor straight back to /dashboard, which left no way to reach it
  // from inside the app; it now offers a link to the dashboard instead.
  if (pathname === '/') {
    return NextResponse.next()
  }

  // /login and /register: someone already signed in has nothing to do on
  // either, so they go to the dashboard before any form is rendered.
  //
  // Two faults are fixed here. `/register` was not matched at all, so a signed-in
  // visitor was served the registration form. And `/login` redirected only on a
  // *valid access token* — which is the minority state, since that token lives
  // fifteen minutes while the session lives seven days. Anyone returning to
  // /login after a quarter of an hour was shown the login form, typed their
  // password, and never learned they had been signed in the whole time. The
  // renewable refresh token is the real test of "signed in", and it is the same
  // one the protected branch below already trusts.
  //
  // One exception: `?session=expired`. The edge can only check cookie
  // signatures, so a cookie whose session the database has already ended
  // (purged by a migration, revoked by a reset) still looks signed in here,
  // while every API route answers 401 and the client sends the person back
  // to /login. Without an escape hatch those two verdicts ping-pong forever
  // — /dashboard redirects to /login, this branch redirects straight back —
  // which is the infinite reload loop seen on 2026-12-17. When the client
  // has already established the session is dead it says so with this flag,
  // and the form is served instead of bouncing.
  if (pathname === '/login' || pathname === '/register') {
    if (request.nextUrl.searchParams.get('session') === 'expired') {
      return NextResponse.next()
    }
    if (token) {
      try {
        await jwtVerify(token, secret)
        return NextResponse.redirect(new URL('/dashboard', request.url))
      } catch {
        // Expired or invalid — fall through to the refresh check.
      }
    }
    if (await hasRenewableSession(request)) {
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
    return NextResponse.next()
  }

  // All other matched routes are protected.
  //
  // The access token lives 15 minutes, the refresh token 7 days. This branch
  // used to redirect to /login **and delete both cookies** whenever the access
  // token failed to verify — which is the normal state of any tab older than
  // fifteen minutes. Reloading such a page destroyed a perfectly valid 7-day
  // refresh token before a single line of client code could spend it, so the
  // session could never be renewed and the person was sent back to the login
  // form. That is the whole of the "logged out after a while" report.
  //
  // An expired access token now falls through to the app when a renewable
  // refresh token is present. The client's auth bootstrap calls /api/auth/me,
  // gets a 401, posts to /api/auth/refresh, and carries on with a new pair.
  // Nothing is trusted by doing this: the page shell renders, but every piece
  // of data on it comes from an API route that authorises independently.
  if (token) {
    try {
      await jwtVerify(token, secret)
      return NextResponse.next()
    } catch {
      // Expired or invalid — fall through to the refresh check below.
    }
  }

  if (await hasRenewableSession(request)) {
    return NextResponse.next()
  }

  // No usable credential of either kind. Now — and only now — clear the pair
  // and send the person to the login page.
  const response = NextResponse.redirect(new URL('/login', request.url))
  response.cookies.delete('access_token')
  response.cookies.delete('refresh_token')
  return response
}

export const config = {
  matcher: [
    '/',
    '/login',
    // Matched so a signed-in visitor is redirected at the edge rather than
    // being shown a registration form they cannot use.
    '/register',
    '/dashboard/:path*',
    '/leads/:path*',
    // The tabbed pages that replaced the list pages below.
    '/outreach/:path*',
    '/resources/:path*',
    // Old list URLs are redirected by next.config.js before this runs; they stay
    // matched so a detail page (/campaigns/[id], /batches/[id]) or any future
    // page under them is still protected.
    '/campaigns/:path*',
    '/followups/:path*',
    '/templates/:path*',
    '/signatures/:path*',
    '/sender-accounts/:path*',
    '/activity/:path*',
    '/settings/:path*',
    '/replies/:path*',
    // These signed-in screens were missing, so a signed-out visitor downloaded
    // and booted the whole app before the client noticed and redirected. The
    // edge now redirects them before any page is served.
    '/batches/:path*',
    '/emails/:path*',
    '/notifications/:path*',
    '/team-performance/:path*',
    '/brands/:path*',
    // Admin screens are protected like every other signed-in route; the role
    // check itself lives in the page and the API, not at the edge.
    '/admin/:path*',
  ],
}
