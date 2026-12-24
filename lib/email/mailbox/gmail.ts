/**
 * Gmail mailbox connection (send-only).
 *
 * Each sender account may connect its owner's Gmail with the single sensitive
 * scope `gmail.send` (plus openid/email to identify the account). No inbox
 * read scope is ever requested. The refresh token is stored encrypted with
 * lib/security/encryption.ts and never leaves the server.
 *
 * The feature fails closed: without GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET /
 * ENCRYPTION_KEY every entry point returns a clear "not configured" error and
 * existing mailbox connections cannot fall back to another provider.
 */
import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import { decrypt, encrypt } from '@/lib/security/encryption'
import { appBaseUrl } from '@/lib/config/appUrl'

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
export const GMAIL_SCOPES = ['openid', 'email', GMAIL_SEND_SCOPE]
export const GMAIL_CALLBACK_PATH = '/api/mailbox/gmail/callback'

export interface GmailConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
}

export function gmailConfig(): GmailConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  const encryptionKey = process.env.ENCRYPTION_KEY
  if (!clientId || !clientSecret || !encryptionKey || !/^[a-f\d]{64}$/i.test(encryptionKey)) return null
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() || `${appBaseUrl()}${GMAIL_CALLBACK_PATH}`
  return { clientId, clientSecret, redirectUri }
}

export const GMAIL_NOT_CONFIGURED =
  'Gmail connect is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ENCRYPTION_KEY.'

// ─── OAuth state (CSRF) + browser-session binding + PKCE ────────────────────
// The signed state alone is NOT authority: anyone holding a connect URL could
// trick the mailbox owner into consenting and land the refresh token on the
// attacker's sender. Three bindings close that:
//   1. The callback requires an authenticated session whose user matches the
//      state user (enforced in the callback route via withAuth).
//   2. A one-time nonce: only its SHA-256 hash rides in the signed state; the
//      nonce itself lives in an httpOnly cookie set on the browser that
//      started the flow, verified and cleared at the callback.
//   3. PKCE (S256): the code verifier lives only in that same cookie, so a
//      stolen code cannot be exchanged from another browser.
// State and cookie both expire after 10 minutes.

export const GMAIL_OAUTH_COOKIE = 'gmail_oauth'
export const GMAIL_OAUTH_COOKIE_PATH = GMAIL_CALLBACK_PATH
export const GMAIL_OAUTH_TTL_SECONDS = 10 * 60

interface StatePayload {
  userId: string
  senderAccountId: string
  /** SHA-256 (hex) of the one-time nonce held in the browser cookie. */
  nonceHash: string
  exp: number
}

function stateSecret(): string {
  const secret = process.env.JWT_ACCESS_SECRET?.trim()
  if (!secret) throw new Error('JWT_ACCESS_SECRET is not set')
  return secret
}

const b64url = (buf: Buffer) => buf.toString('base64url')
const sha256Hex = (value: string) => crypto.createHash('sha256').update(value).digest('hex')

export interface OAuthFlow {
  state: string
  /** Value for the httpOnly GMAIL_OAUTH_COOKIE: `<nonce>.<codeVerifier>`. */
  cookieValue: string
  codeChallenge: string
}

export function createOAuthFlow(userId: string, senderAccountId: string): OAuthFlow {
  const nonce = crypto.randomBytes(32).toString('base64url')
  const codeVerifier = crypto.randomBytes(32).toString('base64url')
  const payload: StatePayload = {
    userId,
    senderAccountId,
    nonceHash: sha256Hex(nonce),
    exp: Date.now() + GMAIL_OAUTH_TTL_SECONDS * 1000,
  }
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = b64url(crypto.createHmac('sha256', stateSecret()).update(body).digest())
  return {
    state: `${body}.${sig}`,
    cookieValue: `${nonce}.${codeVerifier}`,
    codeChallenge: b64url(crypto.createHash('sha256').update(codeVerifier).digest()),
  }
}

export function verifyOAuthState(state: string | null | undefined): StatePayload | null {
  if (!state) return null
  const [body, sig] = state.split('.')
  if (!body || !sig) return null
  const expected = b64url(crypto.createHmac('sha256', stateSecret()).update(body).digest())
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StatePayload
    if (!payload.userId || !payload.senderAccountId || !payload.nonceHash) return null
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null
    return payload
  } catch {
    return null
  }
}

/**
 * Checks the browser cookie against the state and returns the PKCE verifier.
 * Null on any mismatch — the callback must refuse, not fall back.
 */
export function verifyOAuthCookie(
  state: StatePayload,
  cookieValue: string | null | undefined,
): { codeVerifier: string } | null {
  if (!cookieValue) return null
  const [nonce, codeVerifier] = cookieValue.split('.')
  if (!nonce || !codeVerifier) return null
  const presented = Buffer.from(sha256Hex(nonce))
  const expected = Buffer.from(state.nonceHash)
  if (presented.length !== expected.length || !crypto.timingSafeEqual(presented, expected)) {
    return null
  }
  return { codeVerifier }
}

export function gmailAuthUrl(config: GmailConfig, state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

// ─── Token exchange / identity ───────────────────────────────────────────────

export interface GoogleTokens {
  accessToken: string
  refreshToken: string | null
  scope: string
}

export async function exchangeCodeForTokens(
  config: GmailConfig,
  code: string,
  codeVerifier: string,
): Promise<GoogleTokens> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }),
  })
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    scope?: string
    error?: string
    error_description?: string
  }
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description ?? data.error ?? `Google token exchange failed (${response.status})`)
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    // The scope Google actually granted, exactly as reported. Defaulting a
    // missing scope to what we requested would store a connection that looks
    // healthy while every send fails; the callback validates this instead.
    scope: data.scope ?? '',
  }
}

export interface GoogleIdentity {
  email: string
  emailVerified: boolean
}

export async function fetchGoogleIdentity(accessToken: string): Promise<GoogleIdentity> {
  const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const data = (await response.json().catch(() => ({}))) as {
    email?: string
    email_verified?: boolean | string
  }
  if (!response.ok || !data.email) throw new Error('Could not read the Google account email')
  return {
    email: data.email.toLowerCase(),
    // Google reports a boolean; accept the string form some endpoints use.
    // Anything else (missing, false) is NOT verified.
    emailVerified: data.email_verified === true || data.email_verified === 'true',
  }
}

/**
 * The granted scope must actually include gmail.send. A user can untick the
 * permission on Google's consent screen and still complete the flow; storing
 * that connection would look healthy while every send fails.
 */
export function grantedScopeIncludesGmailSend(scope: string): boolean {
  return scope.split(/\s+/).filter(Boolean).includes(GMAIL_SEND_SCOPE)
}

/** The connected Gmail must be the sender identity itself — no impersonation. */
export function emailMatchesSender(connectedEmail: string, senderEmail: string): boolean {
  return connectedEmail.trim().toLowerCase() === senderEmail.trim().toLowerCase()
}

// ─── Connection storage ──────────────────────────────────────────────────────

export interface OwnedSender {
  id: string
  email: string
  ownerId: string
  workspaceId: string
}

/**
 * Loads a sender only when the caller owns it. Admins deliberately get the
 * same refusal as anyone else: Google consent is personal, so nobody can
 * connect (or disconnect) another member's mailbox.
 */
export async function loadOwnedSender(
  senderAccountId: string,
  userId: string,
  workspaceId: string,
): Promise<OwnedSender | null> {
  const sender = await prisma.senderAccount.findFirst({
    where: { id: senderAccountId, workspaceId },
    select: { id: true, email: true, ownerId: true, workspaceId: true },
  })
  if (!sender || sender.ownerId !== userId) return null
  return sender
}

export async function storeGmailConnection(input: {
  sender: OwnedSender
  connectedEmail: string
  refreshToken: string
  scope: string
}) {
  const data = {
    provider: 'GMAIL' as const,
    status: 'CONNECTED' as const,
    email: input.connectedEmail,
    encryptedRefreshToken: encrypt(input.refreshToken),
    scopes: input.scope,
    connectedAt: new Date(),
    lastError: null,
    ownerId: input.sender.ownerId,
    workspaceId: input.sender.workspaceId,
  }
  return prisma.mailboxConnection.upsert({
    where: { senderAccountId_workspaceId: { senderAccountId: input.sender.id, workspaceId: input.sender.workspaceId } },
    create: { senderAccountId: input.sender.id, ...data },
    update: data,
    select: { id: true, provider: true, status: true, email: true, connectedAt: true },
  })
}

export interface RevokeResult {
  revoked: boolean
  error?: string
}

/**
 * Revokes a Google OAuth grant (refresh token) at Google, so the permission
 * itself dies — not just our local copy of it. Best-effort with a short
 * timeout: callers still clear the local token on failure, but must report
 * the failure honestly rather than claiming the grant is gone.
 *
 * A 400 `invalid_token` answer means the token is already invalid/revoked,
 * which is the state we wanted, so it counts as revoked.
 */
export async function revokeGoogleGrant(refreshToken: string): Promise<RevokeResult> {
  try {
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }),
    })
    if (response.ok) return { revoked: true }
    const data = (await response.json().catch(() => ({}))) as { error?: string }
    if (response.status === 400 && data.error === 'invalid_token') {
      return { revoked: true }
    }
    return {
      revoked: false,
      error: `Google revoke failed (${response.status}${data.error ? `: ${data.error}` : ''})`,
    }
  } catch (err) {
    return {
      revoked: false,
      error: err instanceof Error ? err.message : 'Google revoke request failed',
    }
  }
}

export interface DisconnectResult {
  /** The credential was cleared and the sender remains bound to Gmail. */
  disconnected: boolean
  /** Google confirmed the grant is revoked (or already invalid). */
  googleGrantRevoked: boolean
  /** Why revocation did not complete, when it did not. */
  revokeError?: string
}

/** Keep a token-free marker so queued sends cannot switch providers. */
export async function disconnectGmail(senderAccountId: string): Promise<DisconnectResult> {
  const connection = await prisma.mailboxConnection.findFirst({
    where: { senderAccountId },
    select: { id: true, encryptedRefreshToken: true },
  })
  if (!connection?.encryptedRefreshToken) return { disconnected: false, googleGrantRevoked: false }

  // Remove local access before network I/O. A concurrent reconnect replaces
  // the ciphertext, so a stale disconnect must never clear its new grant.
  const changed = await prisma.mailboxConnection.updateMany({
    where: { id: connection.id, encryptedRefreshToken: connection.encryptedRefreshToken },
    data: { status: 'REVOKED', encryptedRefreshToken: '', scopes: '', lastError: null },
  })
  if (changed.count !== 1) throw new Error('Mailbox changed. Refresh and try again.')

  let revoke: RevokeResult
  try {
    revoke = await revokeGoogleGrant(decrypt(connection.encryptedRefreshToken))
  } catch {
    revoke = {
      revoked: false,
      error: 'Stored Gmail token could not be decrypted, so it could not be revoked at Google',
    }
  }
  if (!revoke.revoked) {
    console.warn(
      `[mailbox:gmail:disconnect] local token cleared but Google grant may still be live for sender ${senderAccountId}: ${revoke.error}`,
    )
  }

  return {
    disconnected: true,
    googleGrantRevoked: revoke.revoked,
    ...(revoke.error ? { revokeError: revoke.error } : {}),
  }
}

/** Safe status for API responses — never includes the token. */
export function mailboxStatusView(
  connection: { provider: string; status: string; email: string } | null | undefined,
): { provider: string; status: string; email: string } | null {
  if (!connection) return null
  return { provider: connection.provider, status: connection.status, email: connection.email }
}
