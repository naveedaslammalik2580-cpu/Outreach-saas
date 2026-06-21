import { NextResponse } from 'next/server'

export function successResponse<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ success: true, data }, { status })
}

export function errorResponse(message: string, status = 400): NextResponse {
  return NextResponse.json({ success: false, error: message }, { status })
}

export function notFoundResponse(resource = 'Resource'): NextResponse {
  return errorResponse(`${resource} not found`, 404)
}

export function forbiddenResponse(): NextResponse {
  return errorResponse('Forbidden', 403)
}

export function unauthorizedResponse(): NextResponse {
  return errorResponse('Unauthorized', 401)
}

export function internalErrorResponse(): NextResponse {
  return errorResponse('Internal server error', 500)
}
