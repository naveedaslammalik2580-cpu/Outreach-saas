/**
 * Gmail provider: sends through the sender account's own connected mailbox
 * (users.messages.send, scope gmail.send only).
 *
 * The Gmail route has no fallback. Dispatch routes a
 * connected sender to Gmail alone, because resending through another provider
 * after an uncertain Gmail outcome could deliver the same email twice.
 */
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'
import { formatMessageIdHeader } from '@/lib/email/messageId'
import { listUnsubscribeHeaders } from '@/lib/email/listUnsubscribe'
import {
  isAmbiguousProviderStatus,
  providerTimeoutSignal,
} from '@/lib/email/providerAmbiguity'
import { prisma } from '@/lib/db/client'
import { decrypt } from '@/lib/security/encryption'
import { parseFromHeader } from '@/lib/email/fromAddress'
import { gmailConfig, emailMatchesSender } from '@/lib/email/mailbox/gmail'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import type { ProviderSendOptions, ProviderSendResult } from './types'
import { captureServerMessage } from '@/lib/observability/capture'

export interface GmailMailboxBinding {
  workspaceId: string
  senderAccountId: string
  ownerId: string
  brandId: string
  /**
   * Outreach requires an active sender. The mailbox test send deliberately
   * does not: a newly created sender starts inactive and its owner must be
   * able to prove the connection before an admin activates it.
   */
  requireActiveSender?: boolean
}

export interface GmailSendOptions extends ProviderSendOptions {
  /** MailboxConnection row to send through. Set by sendEmail routing only. */
  mailboxConnectionId?: string
  /**
   * The exact binding this send is authorized for. A connection ID alone is
   * never authority: the provider re-verifies workspace, sender, owner,
   * brand access and sender state against the database before refreshing
   * credentials and again immediately before the send call.
   */
  expectedBinding?: GmailMailboxBinding
  /**
   * Final eligibility fence, called after binding re-verification and
   * immediately before the Gmail send request. False means stop: nothing
   * is sent. Used for pause/cancel/edit/reply/suppression races that
   * landed during token refresh.
   */
  beforeSend?: () => Promise<boolean>
}

function encodeHeader(value: string): string {
  // Strip CR/LF and controls first, then RFC 2047 encoded-word for
  // non-ASCII subjects/names; plain ASCII passes (finding 54).
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ')
  return /^[\x20-\x7e]*$/.test(clean)
    ? clean
    : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`
}

function headerLine(name: string, value: string): string {
  return `${name}: ${value.replace(/[\u0000-\u001f\u007f]+/g, ' ')}`
}

/** Builds the RFC 822 message Gmail's API takes as base64url `raw`. */
export function buildGmailMime(opts: ProviderSendOptions): string {
  const boundary = `----=_Part_${Buffer.from(opts.subject + opts.to).toString('hex').slice(0, 24)}`
  const { name, email } = parseFromHeader(opts.from)
  const from = name && /[^\x20-\x7e]/.test(name) ? `${encodeHeader(name)} <${email}>` : opts.from
  const headers: string[] = [
    headerLine('From', from),
    headerLine('To', opts.to),
    headerLine('Subject', encodeHeader(opts.subject)),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ]
  if (opts.replyTo) headers.push(headerLine('Reply-To', opts.replyTo))
  const messageId = formatMessageIdHeader(opts.rfcMessageId ?? '')
  if (messageId) headers.push(headerLine('Message-ID', messageId))
  const unsubscribe = listUnsubscribeHeaders(opts.unsubscribeToken)
  if (unsubscribe) {
    headers.push(headerLine('List-Unsubscribe', unsubscribe['List-Unsubscribe']))
    headers.push(headerLine('List-Unsubscribe-Post', unsubscribe['List-Unsubscribe-Post']))
  }
  const part = (type: string, body: string) =>
    [
      `--${boundary}`,
      `Content-Type: ${type}; charset="UTF-8"`,
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
    ].join('\r\n')
  return [
    headers.join('\r\n'),
    '',
    part('text/plain', opts.text),
    part('text/html', opts.html),
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

/**
 * Parses a `Retry-After` header (delta-seconds or HTTP-date) into a wait in
 * milliseconds. Returns undefined when the header is absent or unparseable,
 * so callers fall back to their own backoff rather than retrying at once.
 */
function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const at = Date.parse(trimmed)
  if (Number.isNaN(at)) return undefined
  return Math.max(0, at - Date.now())
}

/**
 * Classifies a definite Gmail HTTP rejection into a structured reason code.
 *
 * Classification reads Gmail's own error `reason` fields (for example
 * `rateLimitExceeded`), never the human-readable message prose. Ambiguous
 * statuses (5xx/408) are handled by the caller before this is reached.
 */
function classifyGmailHttpError(
  status: number,
  errorReasons: string[],
  retryAfterMs: number | undefined,
): { reason: string; retryAfterMs?: number } {
  if (errorReasons.includes('dailyLimitExceeded')) {
    return { reason: 'GMAIL_DAILY_LIMIT', retryAfterMs }
  }
  if (
    status === 429 ||
    errorReasons.includes('rateLimitExceeded') ||
    errorReasons.includes('userRateLimitExceeded')
  ) {
    return { reason: 'GMAIL_RATE_LIMITED', retryAfterMs }
  }
  if (status === 401) return { reason: 'GMAIL_AUTH_EXPIRED' }
  return { reason: 'PROVIDER_REJECTED' }
}

async function markExpired(
  connection: { id: string; senderAccountId: string; workspaceId: string; ownerId: string },
  encryptedRefreshToken: string,
): Promise<void> {
  try {
    await prisma.mailboxConnection.updateMany({
      where: {
        id: connection.id,
        senderAccountId: connection.senderAccountId,
        workspaceId: connection.workspaceId,
        ownerId: connection.ownerId,
        status: 'CONNECTED',
        encryptedRefreshToken,
      },
      // Reason code only — raw provider text never lands in the database.
      data: { status: 'EXPIRED', lastError: 'GMAIL_AUTH_EXPIRED' },
    })
  } catch {
    captureServerMessage('Gmail operation failed', { area: 'gmail:markExpired', provider: 'gmail' })
  }
}

export async function refreshGmailAccessToken(
  connectionId: string,
  encryptedRefreshToken: string,
  scope?: { senderAccountId: string; workspaceId: string; ownerId: string },
): Promise<
  | { accessToken: string }
  | { error: string; reason: string; retryAfterMs?: number }
> {
  const config = gmailConfig()
  if (!config) return { error: 'Gmail connect is not configured', reason: 'PROVIDER_REJECTED' }
  let refreshToken: string
  try {
    refreshToken = decrypt(encryptedRefreshToken)
  } catch {
    return {
      error: 'Could not decrypt the Gmail credential. Check the server encryption key.',
      reason: 'PROVIDER_REJECTED',
    }
  }
  let response: Response
  try {
    response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: providerTimeoutSignal(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    })
  } catch {
    // The send call was never made, so this is a definite failure — the
    // message definitely did not go out, whatever the network did. It is a
    // pre-dispatch transient: the grant is not marked expired, because a
    // network failure says nothing about whether the grant is still valid.
    captureServerMessage('Gmail operation failed', { area: 'gmail:refreshAccessToken', provider: 'gmail' })
    return {
      error: 'Gmail connection could not be refreshed.',
      reason: 'GMAIL_TEMPORARY',
    }
  }
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string
    error?: string
    error_description?: string
  }
  if (!response.ok || !data.access_token) {
    // Classification reads data.error (a code); error_description is raw
    // provider prose and is never returned, stored or logged.
    // Client configuration and access-token errors do not invalidate a grant.
    if (data.error === 'invalid_grant') {
      await markExpired({ id: connectionId, senderAccountId: scope?.senderAccountId ?? '', workspaceId: scope?.workspaceId ?? '', ownerId: scope?.ownerId ?? '' }, encryptedRefreshToken)
      return {
        error: 'Gmail connection expired — reconnect Gmail.',
        reason: 'GMAIL_AUTH_EXPIRED',
      }
    }
    if (response.status === 429) {
      return {
        error: 'Gmail connection could not be refreshed.',
        reason: 'GMAIL_RATE_LIMITED',
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      }
    }
    // Transient (5xx/408 etc.): the grant may be fine and nothing was sent,
    // so it must not be marked expired.
    if (isAmbiguousProviderStatus(response.status)) {
      return {
        error: 'Gmail connection could not be refreshed.',
        reason: 'GMAIL_TEMPORARY',
      }
    }
    // Any other definite refusal (for example invalid_client) is a
    // configuration problem a retry cannot fix, and does not expire the grant.
    return {
      error: 'Gmail connection could not be refreshed.',
      reason: 'PROVIDER_REJECTED',
    }
  }
  return { accessToken: data.access_token }
}

interface VerifiedMailbox {
  id: string
  email: string
  status: string
  encryptedRefreshToken: string
  workspaceId: string
  senderAccountId: string
  ownerId: string
}

/**
 * Verifies the full expected binding against current database state:
 * connection (id + sender + workspace + owner + CONNECTED + same credential
 * when `ciphertext` is given), sender (owner + workspace + brand + email +
 * active when required), and the owner's brand access. Returns null on any
 * mismatch. This is the check that stops a disconnected, reassigned,
 * replaced or brand-revoked mailbox from sending after token refresh.
 */
async function verifyMailboxBinding(
  connectionId: string,
  binding: GmailMailboxBinding,
  ciphertext?: string,
): Promise<VerifiedMailbox | null> {
  const connection = await prisma.mailboxConnection.findFirst({
    where: {
      id: connectionId,
      senderAccountId: binding.senderAccountId,
      workspaceId: binding.workspaceId,
      ownerId: binding.ownerId,
      status: 'CONNECTED',
      ...(ciphertext !== undefined ? { encryptedRefreshToken: ciphertext } : {}),
    },
    select: {
      id: true, email: true, status: true, encryptedRefreshToken: true,
      workspaceId: true, senderAccountId: true, ownerId: true,
    },
  })
  if (!connection) return null
  const sender = await prisma.senderAccount.findFirst({
    where: {
      id: binding.senderAccountId,
      workspaceId: binding.workspaceId,
      ownerId: binding.ownerId,
      brandId: binding.brandId,
    },
    select: { id: true, email: true, isActive: true },
  })
  if (!sender) return null
  if (binding.requireActiveSender !== false && !sender.isActive) return null
  if (!emailMatchesSender(connection.email, sender.email)) return null
  const brandOk = await principalBrandAccessWithin(
    prisma as never,
    binding.ownerId,
    binding.workspaceId,
    binding.brandId,
  )
  if (!brandOk) return null
  return connection
}

export async function sendViaGmail(opts: GmailSendOptions): Promise<ProviderSendResult> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE, reason: 'DELIVERY_DISABLED' }
  }
  if (!opts.mailboxConnectionId || !opts.expectedBinding) {
    return {
      success: false,
      error: 'No Gmail mailbox is connected for this sender',
      reason: 'GMAIL_DISCONNECTED',
    }
  }
  const binding = opts.expectedBinding
  // Pre-dispatch lookups: a database failure here means nothing was sent, so
  // it is a definite, retryable transient — never ambiguous, and never a
  // reason to mark the grant expired.
  let connection: VerifiedMailbox | null
  try {
    connection = await verifyMailboxBinding(opts.mailboxConnectionId, binding)
  } catch {
    captureServerMessage('Gmail operation failed', { area: 'gmail:mailboxLookup', provider: 'gmail' })
    return {
      success: false,
      error: 'Gmail connection could not be verified, so the message was not sent.',
      reason: 'GMAIL_TEMPORARY',
    }
  }
  if (!connection) {
    return {
      success: false,
      error: 'Gmail connection expired — reconnect Gmail.',
      reason: 'GMAIL_DISCONNECTED',
    }
  }
  if (!emailMatchesSender(connection.email, parseFromHeader(opts.from).email)) {
    return {
      success: false,
      error: 'Gmail address does not match the sender.',
      reason: 'PROVIDER_REJECTED',
    }
  }
  const refreshed = await refreshGmailAccessToken(connection.id, connection.encryptedRefreshToken, {
    senderAccountId: connection.senderAccountId,
    workspaceId: connection.workspaceId,
    ownerId: connection.ownerId,
  })
  if ('error' in refreshed) {
    return {
      success: false,
      error: refreshed.error,
      reason: refreshed.reason,
      ...(refreshed.retryAfterMs !== undefined ? { retryAfterMs: refreshed.retryAfterMs } : {}),
    }
  }

  // Refresh may take seconds. Re-verify the whole binding — same grant,
  // same sender/owner/workspace/brand, still active and authorized —
  // immediately before the send call.
  let active: VerifiedMailbox | null
  try {
    active = await verifyMailboxBinding(
      connection.id,
      binding,
      connection.encryptedRefreshToken,
    )
  } catch {
    captureServerMessage('Gmail operation failed', { area: 'gmail:mailboxRecheck', provider: 'gmail' })
    return {
      success: false,
      error: 'Gmail connection could not be verified, so the message was not sent.',
      reason: 'GMAIL_TEMPORARY',
    }
  }
  if (!active) {
    return {
      success: false,
      error: 'Gmail connection changed during refresh.',
      reason: 'GMAIL_DISCONNECTED',
    }
  }

  if (opts.beforeSend) {
    let allowed = false
    try {
      allowed = await opts.beforeSend()
    } catch {
      captureServerMessage('Gmail operation failed', { area: 'gmail:finalFence', provider: 'gmail' })
    }
    if (!allowed) {
      return {
        success: false,
        error: 'This send was stopped before it was sent.',
        reason: 'SEND_STOPPED',
      }
    }
  }

  // Built before the try: a rendering throw is a definite pre-dispatch
  // failure, while anything thrown by the fetch itself happened after the
  // request was issued and may follow Gmail acceptance.
  const raw = Buffer.from(buildGmailMime(opts), 'utf8').toString('base64url')
  try {
    const response = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        signal: providerTimeoutSignal(),
        headers: {
          Authorization: `Bearer ${refreshed.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          raw,
        }),
      },
    )
    const data = (await response.json().catch(() => null)) as {
      id?: string
      error?: {
        status?: string
        errors?: Array<{ reason?: string }>
      }
    } | null
    if (!response.ok) {
      // Raw Gmail error prose is never returned, stored or logged; the
      // structured reason code below carries everything callers need.
      captureServerMessage('Gmail send rejected', { area: 'gmail:send', workspaceId: connection.workspaceId, provider: 'gmail', status: response.status })
      // 5xx/408 do not prove Gmail rejected the message. Uncertain; and
      // Gmail sends never fail over to another provider regardless.
      if (isAmbiguousProviderStatus(response.status)) {
        return {
          success: false,
          error: 'Gmail did not confirm this message.',
          reason: 'PROVIDER_UNCERTAIN',
          ambiguous: true,
        }
      }
      const errorReasons = (data?.error?.errors ?? [])
        .map((entry) => entry.reason)
        .filter((reason): reason is string => typeof reason === 'string')
      const classified = classifyGmailHttpError(
        response.status,
        errorReasons,
        parseRetryAfterMs(response.headers.get('retry-after')),
      )
      return {
        success: false,
        error: 'Gmail rejected this message.',
        reason: classified.reason,
        ...(classified.retryAfterMs !== undefined
          ? { retryAfterMs: classified.retryAfterMs }
          : {}),
      }
    }
    if (!data?.id) {
      // 2xx with a malformed body or no message id: Gmail said success, so
      // the message was very likely accepted. Uncertain, not a failure.
      captureServerMessage('Gmail success response without a message id', { area: 'gmail:send', workspaceId: connection.workspaceId, provider: 'gmail', status: response.status })
      return {
        success: false,
        error: 'Gmail returned a success response that could not be verified',
        reason: 'PROVIDER_UNCERTAIN',
        ambiguous: true,
      }
    }
    return { success: true, providerMessageId: data.id }
  } catch {
    captureServerMessage('Gmail operation failed', { area: 'gmail:send', provider: 'gmail' })
    // The request was issued; an unrecognised transport error does not
    // prove non-acceptance. Default to uncertain — a blind retry of an
    // accepted message is the duplicate this phase exists to prevent.
    return {
      success: false,
      error: 'Gmail did not confirm this message.',
      reason: 'PROVIDER_UNCERTAIN',
      ambiguous: true,
    }
  }
}
