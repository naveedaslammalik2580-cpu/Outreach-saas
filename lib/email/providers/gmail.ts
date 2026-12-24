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
  isAmbiguousProviderError,
  isAmbiguousProviderStatus,
  providerTimeoutSignal,
} from '@/lib/email/providerAmbiguity'
import { prisma } from '@/lib/db/client'
import { decrypt } from '@/lib/security/encryption'
import { parseFromHeader } from '@/lib/email/fromAddress'
import { gmailConfig, emailMatchesSender } from '@/lib/email/mailbox/gmail'
import type { ProviderSendOptions, ProviderSendResult } from './types'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'

export interface GmailSendOptions extends ProviderSendOptions {
  /** MailboxConnection row to send through. Set by sendEmail routing only. */
  mailboxConnectionId?: string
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

async function markExpired(connectionId: string, encryptedRefreshToken: string, error: string): Promise<void> {
  try {
    await prisma.mailboxConnection.updateMany({
      where: { id: connectionId, status: 'CONNECTED', encryptedRefreshToken },
      data: { status: 'EXPIRED', lastError: error.slice(0, 500) },
    })
  } catch (err) {
    captureServerError(err, { area: 'gmail:markExpired', provider: 'gmail' })
  }
}

export async function refreshGmailAccessToken(
  connectionId: string,
  encryptedRefreshToken: string,
): Promise<{ accessToken: string } | { error: string }> {
  const config = gmailConfig()
  if (!config) return { error: 'Gmail connect is not configured' }
  let refreshToken: string
  try {
    refreshToken = decrypt(encryptedRefreshToken)
  } catch {
    return { error: 'Could not decrypt the Gmail credential. Check the server encryption key.' }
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
  } catch (err) {
    // The send call was never made, so this is a definite failure — the
    // message definitely did not go out, whatever the network did.
    const message = err instanceof Error ? err.message : 'Gmail token refresh failed'
    captureServerError(err, { area: 'gmail:refreshAccessToken', provider: 'gmail' })
    return { error: `Gmail connection could not be refreshed. (${message})` }
  }
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string
    error?: string
    error_description?: string
  }
  if (!response.ok || !data.access_token) {
    const message = data.error_description ?? data.error ?? `Gmail token refresh failed (${response.status})`
    // Client configuration and access-token errors do not invalidate a grant.
    if (data.error === 'invalid_grant') {
      await markExpired(connectionId, encryptedRefreshToken, message)
      return { error: `Gmail connection expired — reconnect Gmail. (${message})` }
    }
    // Transient (5xx etc.): the grant may be fine and nothing was sent.
    return { error: `Gmail connection could not be refreshed. (${message})` }
  }
  return { accessToken: data.access_token }
}

export async function sendViaGmail(opts: GmailSendOptions): Promise<ProviderSendResult> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }
  if (!opts.mailboxConnectionId) {
    return { success: false, error: 'No Gmail mailbox is connected for this sender' }
  }
  try {
    const connection = await prisma.mailboxConnection.findUnique({
      where: { id: opts.mailboxConnectionId },
      select: { id: true, email: true, status: true, encryptedRefreshToken: true, workspaceId: true },
    })
    if (!connection || connection.status !== 'CONNECTED') {
      return { success: false, error: 'Gmail connection expired — reconnect Gmail.' }
    }
    if (!emailMatchesSender(connection.email, parseFromHeader(opts.from).email)) {
      return { success: false, error: 'Gmail address does not match the sender.' }
    }
    const refreshed = await refreshGmailAccessToken(connection.id, connection.encryptedRefreshToken)
    if ('error' in refreshed) return { success: false, error: refreshed.error }

    // Refresh may take seconds. Check that the same grant is still active.
    const active = await prisma.mailboxConnection.findFirst({
      where: { id: connection.id, status: 'CONNECTED', encryptedRefreshToken: connection.encryptedRefreshToken },
      select: { id: true },
    })
    if (!active) return { success: false, error: 'Gmail connection changed during refresh.' }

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
          raw: Buffer.from(buildGmailMime(opts), 'utf8').toString('base64url'),
        }),
      },
    )
    const data = (await response.json().catch(() => null)) as {
      id?: string
      error?: { message?: string; status?: string }
    } | null
    if (!response.ok) {
      const message = data?.error?.message ?? `Gmail error ${response.status}`
      captureServerMessage(message, { area: 'gmail:send', workspaceId: connection.workspaceId, provider: 'gmail', status: response.status })
      // 5xx/408 do not prove Gmail rejected the message. Uncertain; and
      // Gmail sends never fail over to another provider regardless.
      return {
        success: false,
        error: message,
        ...(isAmbiguousProviderStatus(response.status) ? { ambiguous: true } : {}),
      }
    }
    if (!data?.id) {
      // 2xx with a malformed body or no message id: Gmail said success, so
      // the message was very likely accepted. Uncertain, not a failure.
      captureServerMessage('Gmail success response without a message id', { area: 'gmail:send', workspaceId: connection.workspaceId, provider: 'gmail', status: response.status })
      return {
        success: false,
        error: 'Gmail returned a success response that could not be verified',
        ambiguous: true,
      }
    }
    return { success: true, providerMessageId: data.id }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gmail send failed'
    captureServerError(err, { area: 'gmail:send', provider: 'gmail' })
    return { success: false, error: message, ambiguous: isAmbiguousProviderError(err) }
  }
}
