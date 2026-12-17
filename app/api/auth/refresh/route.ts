import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { verifyRefreshToken, generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { validateRefreshToken, revokeRefreshFamily } from '@/lib/auth/session'
import { getUserById } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { applySecurityHeaders } from '@/lib/security/headers'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { hashAuthToken } from '@/lib/auth/tokenHash'
import { isDatabaseUnavailable } from '@/lib/db/availability'

/**
 * How long after rotation a replayed token is still treated as a racing
 * duplicate rather than theft. Concurrent refreshes are ordinary — React's
 * development double-invoke, several tabs, a retry after a dropped response
 * whose Set-Cookie never landed — and the loser necessarily presents the
 * just-consumed token. Inside this window it gets a 409 and no new
 * credential (so a thief replaying that fast gains nothing either); outside
 * it, the family is revoked and the session generation bumped.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000

/**
 * Clears the auth pair.
 *
 * Used only where the presented credential is provably unusable — a bad
 * signature, an expired JWT, or detected reuse. It is deliberately **not**
 * used when a rotation simply loses a race: see the `rotated` branch below.
 */
function clearAuthCookies(response: NextResponse): void {
  const base = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, maxAge: 0, path: '/' }
  response.cookies.set('access_token', '', base)
  response.cookies.set('refresh_token', '', base)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rawToken = request.cookies.get('refresh_token')?.value
    if (!rawToken) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'No refresh token' }, { status: 401 }),
      )
    }

    const jwtPayload = verifyRefreshToken(rawToken)
    if (!jwtPayload) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const dbRecord = await validateRefreshToken(rawToken)
    if (!dbRecord) {
      // No row for a signature-valid token: logout deleted it, a password
      // reset purged it, or it expired. Rotation no longer deletes rows
      // (consumed tokens stay as tombstones), so this is not the refresh
      // race it used to be — but the cookies are still left alone, because
      // a concurrent logout/reset in another tab may have just replaced
      // them with a fresh pair this response must not wipe. A dead session
      // still 401s on every later call and the layout sends the person to
      // /login.
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 }),
      )
    }

    if (dbRecord.revokedAt) {
      // This token was already consumed by a rotation. Inside the grace
      // window that is the ordinary concurrent-refresh race: refuse with
      // 409, issue nothing, touch no cookies (the winner's fresh pair is
      // in them). Outside it, someone is replaying an old credential —
      // treat as theft: revoke the whole family and bump the session
      // generation so every access token from this sign-in dies too.
      if (Date.now() - dbRecord.revokedAt.getTime() <= REFRESH_REUSE_GRACE_MS) {
        return applySecurityHeaders(
          NextResponse.json({ error: 'Refresh already in progress' }, { status: 409 }),
        )
      }
      console.error(
        `[auth:refresh] refresh-token reuse detected user=${dbRecord.userId} ` +
          `family=${dbRecord.familyId ?? 'legacy'} generation=${dbRecord.generation}; revoking family`,
      )
      try {
        await revokeRefreshFamily(dbRecord.userId, dbRecord.familyId)
      } catch (revokeError) {
        // The user row may already be gone; the credential is refused
        // either way, so a failed revocation must not turn this into a 500
        // that leaves the cookies in place.
        console.error('[auth:refresh] family revocation failed', revokeError)
      }
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const user = await getUserById(dbRecord.userId)
    if (!user) {
      const res = NextResponse.json({ error: 'User not found' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    // The presented credential must belong to the current session generation.
    // Checked here for a fast refusal and again inside the transaction below,
    // which is what actually closes the race with a concurrent reset.
    if (jwtPayload.sv !== user.sessionVersion) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000)

    // ── Rotation, conditional on the session not having been revoked ─────────
    //
    // The whole rotation is one transaction and every step is conditional, so a
    // password reset running concurrently cannot be overtaken:
    //
    //   * `sessionVersion` is re-read *inside* the transaction, so a reset that
    //     lands between the earlier read and this point is still caught. The
    //     integer generation is the authority here, not any timestamp;
    //   * consuming the presented row is a conditional update (only while
    //     still unconsumed), so a concurrent rotation or a reset's delete
    //     makes it match nothing and the rotation aborts instead of minting
    //     a replacement. The consumed row stays as a tombstone for reuse
    //     detection until it expires.
    const rotated = await prisma.$transaction(async (tx) => {
      const fresh = await tx.user.findUnique({
        where: { id: user.id },
        select: { sessionVersion: true },
      })
      if (!fresh || fresh.sessionVersion !== jwtPayload.sv) return null

      const consumed = await tx.refreshToken.updateMany({
        where: { token: hashAuthToken(rawToken), revokedAt: null },
        data: { revokedAt: new Date() },
      })
      if (consumed.count !== 1) return null

      // The new pair carries the generation confirmed in this transaction,
      // and continues the presented token's family. A legacy row with no
      // family starts one now; its tombstone keeps familyId null, and
      // reuse of it revokes by user instead (see revokeRefreshFamily).
      const rotatedRefresh = generateRefreshToken({ userId: user.id, sv: fresh.sessionVersion })
      await tx.refreshToken.create({
        data: {
          token: hashAuthToken(rotatedRefresh),
          userId: user.id,
          expiresAt,
          familyId: dbRecord.familyId ?? crypto.randomUUID(),
          generation: dbRecord.generation + 1,
        },
      })

      // Tombstones only need to live until the token they record expires;
      // sweep this user's expired rows so rotation does not grow the table
      // without bound.
      await tx.refreshToken.deleteMany({
        where: { userId: user.id, expiresAt: { lt: new Date() } },
      })

      return { refreshToken: rotatedRefresh, sessionVersion: fresh.sessionVersion }
    })

    if (!rotated) {
      // The rotation aborted: this exact row was consumed between the read
      // above and the transaction. Two requests refreshing at once is ordinary
      // — React's development double-invoke does it on every mount, and a
      // dashboard firing several API calls in parallel does it in production —
      // and exactly one of them must lose.
      //
      // The loser used to call `clearAuthCookies`, which wiped the brand-new
      // pair the winner had just issued. The session died a few hundred
      // milliseconds after being successfully renewed, which is why a reload
      // after the access token expired still ended at the login form.
      //
      // Losing a race is not evidence of an invalid session, so the cookies are
      // left exactly as the winner set them and this caller simply retries.
      return applySecurityHeaders(
        NextResponse.json({ error: 'Refresh already in progress' }, { status: 409 }),
      )
    }

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      sv: rotated.sessionVersion,
    })
    const newRefreshToken = rotated.refreshToken

    const cookieBase = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
    }

    // Cookie-only, like login and register: the access token travels solely
    // in the httpOnly cookie. Returning it in the JSON body made it readable
    // by page JavaScript and by any intermediary that logs bodies, defeating
    // the httpOnly posture. The client treats a 200 here as "cookies are
    // fresh" and clears any in-memory Bearer copy so the cookie is used.
    // Also refresh the CSRF token so the client always has a valid CSRF
    // cookie after a token rotation.
    const response = NextResponse.json({ ok: true })
    response.cookies.set('access_token', accessToken, { ...cookieBase, maxAge: ACCESS_TOKEN_TTL_SECONDS })
    response.cookies.set('refresh_token', newRefreshToken, { ...cookieBase, maxAge: REFRESH_TOKEN_TTL_SECONDS })
    setCsrfCookie(response, generateCsrfToken())
    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:refresh]', error)
    // A database that would not answer says nothing about the credential,
    // so this is a 503 and the cookies are preserved — the same session
    // may refresh fine once the database is back. Answering 401 here (or
    // clearing the pair) would sign the person out over an outage and,
    // with a signature-valid cookie left behind, feed the /login <->
    // /dashboard redirect loop.
    if (isDatabaseUnavailable(error)) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 }),
      )
    }
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
