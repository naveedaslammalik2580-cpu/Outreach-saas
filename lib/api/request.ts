import { randomUUID } from 'crypto'
import type { NextRequest } from 'next/server'

// L-02: shared utility — previously duplicated in login, register, and
// forgot-password routes. Single place to change if header names shift.
export function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  )
}

// L-06: request correlation ID — honour an upstream X-Request-ID if present
// (e.g. from Azure Front Door), otherwise generate a fresh UUID.
export function getOrCreateRequestId(request: NextRequest): string {
  return request.headers.get('x-request-id') ?? randomUUID()
}
