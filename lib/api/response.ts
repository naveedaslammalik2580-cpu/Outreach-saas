import { NextResponse } from 'next/server'

export function successResponse<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ success: true, data }, { status })
}

export function errorResponse(message: string, status = 400, code?: string): NextResponse {
  return NextResponse.json(
    { success: false, error: message, ...(code ? { code } : {}) },
    { status },
  )
}

export function notFoundResponse(resource = 'Resource'): NextResponse {
  return errorResponse(`${resource} not found`, 404)
}

/**
 * 403 — an operation no member may perform at all.
 *
 * Reserved for exactly that. A record that exists but is out of the caller's
 * reach answers 404 instead, so the difference between the two cannot be used
 * to enumerate another tenant's or another member's data.
 */
export function forbiddenResponse(message = 'Forbidden'): NextResponse {
  return errorResponse(message, 403)
}

export function unauthorizedResponse(): NextResponse {
  return errorResponse('Unauthorized', 401)
}

export function internalErrorResponse(): NextResponse {
  return errorResponse('Internal server error', 500)
}
