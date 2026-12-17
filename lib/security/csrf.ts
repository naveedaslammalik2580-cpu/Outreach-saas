import { NextRequest, NextResponse } from 'next/server'
import { randomBytes, timingSafeEqual } from 'crypto'

const CSRF_COOKIE = 'csrf_token'
const CSRF_HEADER = 'x-csrf-token'
const TOKEN_LENGTH = 32

export function generateCsrfToken(): string {
  return randomBytes(TOKEN_LENGTH).toString('hex')
}

export function setCsrfCookie(response: NextResponse, token: string): void {
  response.cookies.set(CSRF_COOKIE, token, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
  })
}

export function validateCsrfToken(request: NextRequest): boolean {
  const cookieToken = request.cookies.get(CSRF_COOKIE)?.value
  const headerToken = request.headers.get(CSRF_HEADER)

  if (!cookieToken || !headerToken) return false
  // Tokens we issue are 32 random bytes as hex; anything else was not issued
  // by generateCsrfToken and is refused before comparison. (Binding the token
  // to the session needs the session id plumbed into this check and its
  // caller in withAuth — left for its own change, finding 56. The cookie is
  // SameSite=strict, which is what currently carries the CSRF defence.)
  if (!/^[0-9a-f]{64}$/.test(cookieToken) || !/^[0-9a-f]{64}$/.test(headerToken)) return false
  if (cookieToken.length !== headerToken.length) return false

  try {
    const a = Buffer.from(cookieToken, 'utf8')
    const b = Buffer.from(headerToken, 'utf8')
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

// L-03: withCsrf wrapper removed — CSRF validation is applied centrally in
// lib/auth/withAuth.ts (withAuth) for all cookie-authenticated mutating requests.
// Keeping a second, unused wrapper would only create maintenance confusion.
