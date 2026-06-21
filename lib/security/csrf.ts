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

type CsrfHandler = (request: NextRequest) => Promise<NextResponse>

export function withCsrf(handler: CsrfHandler): CsrfHandler {
  return async (request: NextRequest): Promise<NextResponse> => {
    if (!validateCsrfToken(request)) {
      return NextResponse.json({ error: 'Invalid CSRF token' }, { status: 403 })
    }
    return handler(request)
  }
}
