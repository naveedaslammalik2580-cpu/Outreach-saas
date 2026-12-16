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
 * sending falls back to the existing Brevo/Resend path.
 */
import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import { encrypt } from '@/lib/security/encryption'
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
  const encryptionKey = process.env.ENCRYPTION_KEY?.trim()
  if (!clientId || !clientSecret || !encryptionKey || encryptionKey.length !== 64) return null
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() || `${appBaseUrl()}${GMAIL_CALLBACK_PATH}`
  return { clientId, clientSecret, redirectUri }
}

export const GMAIL_NOT_CONFIGURED =
  'Gmail connect is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ENCRYPTION_KEY.'

// ─── OAuth state (CSRF) ──────────────────────────────────────────────────────
// HMAC-signed, short-lived, bound to the user and sender account that started
// the flow. The callback refuses anything else, so a code obtained for one
// sender cannot be replayed onto another.

interface StatePayload {
  userId: string
  senderAccountId: string
  nonce: string
  exp: number
}

function stateSecret(): string {
  const secret = process.env.JWT_ACCESS_SECRET?.trim()
  if (!secret) throw new Error('JWT_ACCESS_SECRET is not set')
  return secret
}

const b64url = (buf: Buffer) => buf.toString('base64url')

export function createOAuthState(userId: string, senderAccountId: string): string {
  const payload: StatePayload = {
    userId,
    senderAccountId,
    nonce: crypto.randomBytes(16).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  }
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = b64url(crypto.createHmac('sha256', stateSecret()).update(body).digest())
  return `${body}.${sig}`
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
    if (!payload.userId || !payload.senderAccountId || payload.exp < Date.now()) return null
    return payload
  } catch {
    return null
  }
}

export function gmailAuthUrl(config: GmailConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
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
): Promise<GoogleTokens> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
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
    scope: data.scope ?? GMAIL_SCOPES.join(' '),
  }
}

export async function fetchGoogleEmail(accessToken: string): Promise<string> {
  const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const data = (await response.json().catch(() => ({}))) as { email?: string }
  if (!response.ok || !data.email) throw new Error('Could not read the Google account email')
  return data.email.toLowerCase()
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

export async function disconnectGmail(senderAccountId: string): Promise<boolean> {
  const result = await prisma.mailboxConnection.deleteMany({ where: { senderAccountId } })
  return result.count > 0
}

/** Safe status for API responses — never includes the token. */
export function mailboxStatusView(
  connection: { provider: string; status: string; email: string } | null | undefined,
): { provider: string; status: string; email: string } | null {
  if (!connection) return null
  return { provider: connection.provider, status: connection.status, email: connection.email }
}
