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
}

export interface SendEmailOutput {
  success: boolean
  provider?: Provider
  providerMessageId?: string
  error?: string
  /** Human-readable detail for a refusal. */
  reason?: string
  /**
   * The provider call ended without a definite answer, so the message may have
   * been delivered. An uncertain result requires reconciliation.
   */
  ambiguous?: boolean
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailOutput> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  const { workspaceId, senderAccountId, mailboxOwnerId, ...opts } = input

  // ── 1. Pre-send validation (does not count against usage) ────────────────
  const validation = await validateEmail(opts.to)
  if (!validation.valid) {
    console.warn('[sendEmail] invalid recipient:', validation.reason)
    return { success: false, error: 'invalid_recipient', reason: validation.reason }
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
      error: 'missing_workspace_context',
      reason: 'Outreach sends require a workspace so suppression can be checked; the message was not sent.',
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
        error: 'suppressed',
        reason: `Address is suppressed (${suppressed.reason})`,
      }
    }
  } catch (err) {
    captureServerError(err, { area: 'sendEmail:suppressionCheck', workspaceId })
    return {
      success: false,
      error: 'suppression_check_failed',
      reason: 'Suppression could not be verified, so the message was not sent.',
    }
  }

  if (!senderAccountId || !mailboxOwnerId) return disconnected()
  let connection: { id: string; status: string; ownerId: string } | null
  try {
    connection = await prisma.mailboxConnection.findFirst({
      where: { senderAccountId, workspaceId },
      select: { id: true, status: true, ownerId: true },
    })
  } catch (err) {
    captureServerError(err, { area: 'sendEmail:mailboxLookup', workspaceId, provider: 'gmail' })
    return {
      success: false,
      provider: 'gmail',
      error: 'gmail_connection_check_failed',
      reason: 'Gmail connection could not be verified, so the message was not sent.',
    }
  }
  if (!connection || connection.status !== 'CONNECTED') return disconnected()
  if (connection.ownerId !== mailboxOwnerId) {
    return { success: false, provider: 'gmail', error: 'Only the Gmail owner can use this mailbox.' }
  }
  const result = await sendViaGmail({ ...opts, mailboxConnectionId: connection.id })
  if (result.success) {
    return { success: true, provider: 'gmail', providerMessageId: result.providerMessageId }
  }
  return {
    success: false,
    provider: 'gmail',
    error: result.error ?? 'Gmail send failed',
    ...(result.ambiguous ? { ambiguous: true } : {}),
  }
}

function disconnected(): SendEmailOutput {
  return {
    success: false,
    provider: 'gmail',
    error: 'gmail_not_connected',
    reason: 'Connect or reconnect your Gmail mailbox before sending.',
  }
}
