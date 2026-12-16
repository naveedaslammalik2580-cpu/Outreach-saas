/**
 * Route plumbing shared by the Phase 5 endpoints.
 *
 * Wraps `withAuth` (which handles the token, CSRF for cookie-authenticated
 * mutations, rate limiting and security headers) and then resolves the actor
 * from the database, so a handler always receives a trusted identity rather
 * than JWT claims.
 */
import type { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse } from '@/lib/api/response'
import { resolveActor, type Actor } from './authz'

type ActorHandler = (
  request: NextRequest,
  actor: Actor,
) => Promise<NextResponse>

/** Authenticated route whose handler gets a database-resolved actor. */
export function withActor(handler: ActorHandler) {
  return (request: NextRequest): Promise<NextResponse> =>
    withAuth(async (req, ctx: AuthContext) => {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      try {
        return await handler(req, resolved.actor)
      } catch (error) {
        console.error('[route]', error)
        return errorResponse('Internal server error', 500)
      }
    })(request)
}

/** Parses a JSON body, returning `{}` rather than throwing on bad input. */
export async function readJson(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function str(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  return typeof value === 'string' ? value : undefined
}

export function num(rec: Record<string, unknown>, key: string): number | undefined {
  const value = rec[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function bool(rec: Record<string, unknown>, key: string): boolean | undefined {
  const value = rec[key]
  return typeof value === 'boolean' ? value : undefined
}

export function strArray(rec: Record<string, unknown>, key: string): string[] {
  const value = rec[key]
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** Maps a service failure onto an HTTP response. */
export function serviceError(result: { status: number; error: string }): NextResponse {
  return errorResponse(result.error, result.status)
}
