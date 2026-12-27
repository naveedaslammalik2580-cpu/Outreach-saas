import { prisma } from '@/lib/db/client'
import { sendViaGmail } from './providers/gmail'
import { validateEmail } from './validateEmail'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'
import type { ProviderSendOptions } from './providers/types'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export type Provider = 'gmail'

export interface SendEmailInput extends ProviderSendOptions {
  /**
   * The workspace this outreach belongs to. Required: suppression is
   * workspace-scoped, so a send without it cannot be checked and is refused
   * rather than sent unchecked. Account/transactional email does not use
   * this entry point (see lib/email/transactional.ts).
   */
  workspaceId: string
  senderAccountId: string
  mailboxOwnerId: string
  /** Brand the message is sent as; part of the mailbox binding. */
  brandId: string
  beforeSend?: () => Promise<boolean>
}

export interface SendEmailOutput {
  success: boolean
  provider?: Provider
  providerMessageId?: string
  /** Human-readable failure detail. Never classify on this prose. */
  error?: string
  /**
   * Machine-readable failure code (see `ProviderSendResult.reason` for the
   * known codes). Callers classify on this, not on `error`.
   */
  reason?: string
  /** Provider-supplied minimum wait before retrying, when it gave one. */
  retryAfterMs?: number
  /**
   * The provider call ended without a definite answer, so the message may have
   * been delivered. An uncertain result requires reconciliation.
   */
  ambiguous?: boolean
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailOutput> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE, reason: 'DELIVERY_DISABLED' }
  }

  const { workspaceId, senderAccountId, mailboxOwnerId, brandId, beforeSend, ...opts } = input

  // ── 1. Pre-send validation (does not count against usage) ────────────────
  const validation = await validateEmail(opts.to)
  if (!validation.valid) {
    console.warn('[sendEmail] invalid recipient:', validation.reason)
    return {
      success: false,
      error: validation.reason ?? 'Invalid recipient address.',
      reason: 'INVALID_RECIPIENT',
    }
  }

  // ── 2. Suppression check (does not count against usage) ──────────────────
  // Fail closed. Suppression is the record that a person asked not to be
  // mailed (or bounced/complained); if it cannot be checked — no workspace
  // context, or the database read fails — the message is not sent. The
  // caller records the failure, and a later retry re-checks from scratch.
  if (!workspaceId?.trim()) {
    captureServerMessage('Outreach send without workspaceId refused', { area: 'sendEmail:missingWorkspace' })
    return {
      success: false,
      error: 'Outreach sends require a workspace so suppression can be checked; the message was not sent.',
      reason: 'MISSING_WORKSPACE_CONTEXT',
    }
  }
  const recipientNormalised = opts.to.trim().toLowerCase()
  try {
    const suppressed = await prisma.emailSuppression.findUnique({
      where: { workspaceId_email: { workspaceId, email: recipientNormalised } },
      select: { reason: true },
    })
    if (suppressed) {
      console.info('[sendEmail] suppressed recipient:', suppressed.reason)
      return {
        success: false,
        error: `Address is suppressed (${suppressed.reason})`,
        reason: 'SUPPRESSED',
      }
    }
  } catch (err) {
    // Nothing was sent and the check itself failed, so this is a definite,
    // retryable transient rather than a permanent refusal.
    captureServerError(err, { area: 'sendEmail:suppressionCheck', workspaceId })
    return {
      success: false,
      error: 'Suppression could not be verified, so the message was not sent.',
      reason: 'GMAIL_TEMPORARY',
    }
  }

  if (!senderAccountId || !mailboxOwnerId || !brandId) return disconnected()
  let connection: { id: string; status: string; ownerId: string } | null
  try {
    connection = await prisma.mailboxConnection.findFirst({
      where: { senderAccountId, workspaceId },
      select: { id: true, status: true, ownerId: true },
    })
  } catch (err) {
    // As with the suppression check: pre-dispatch, definite, retryable.
    captureServerError(err, { area: 'sendEmail:mailboxLookup', workspaceId, provider: 'gmail' })
    return {
      success: false,
      provider: 'gmail',
      error: 'Gmail connection could not be verified, so the message was not sent.',
      reason: 'GMAIL_TEMPORARY',
    }
  }
  if (!connection || connection.status !== 'CONNECTED') {
    return disconnected(connection?.status === 'EXPIRED')
  }
  if (connection.ownerId !== mailboxOwnerId) {
    return {
      success: false,
      provider: 'gmail',
      error: 'Only the Gmail owner can use this mailbox.',
      reason: 'PROVIDER_REJECTED',
    }
  }
  const result = await sendViaGmail({
    ...opts,
    mailboxConnectionId: connection.id,
    expectedBinding: { workspaceId, senderAccountId, ownerId: mailboxOwnerId, brandId },
    beforeSend,
  })
  if (result.success) {
    return { success: true, provider: 'gmail', providerMessageId: result.providerMessageId }
  }
  return {
    success: false,
    provider: 'gmail',
    error: result.error ?? 'Gmail send failed',
    reason: result.reason ?? (result.ambiguous ? 'PROVIDER_UNCERTAIN' : 'PROVIDER_REJECTED'),
    ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
    ...(result.ambiguous ? { ambiguous: true } : {}),
  }
}

function disconnected(expired = false): SendEmailOutput {
  return {
    success: false,
    provider: 'gmail',
    error: 'Connect or reconnect your Gmail mailbox before sending.',
    reason: expired ? 'GMAIL_AUTH_EXPIRED' : 'GMAIL_DISCONNECTED',
  }
}
