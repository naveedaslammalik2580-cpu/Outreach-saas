/** Translate standalone retries to the same dispatch pipeline as manual sends. */
import crypto from 'crypto'
import { EmailSource } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { dispatchOutreach } from '@/lib/server/dispatch'
import type { Provider } from './sendEmail'

export type SendEmailOptions = {
  to: string
  senderAccountId: string
  subject: string
  body: string
  leadId: string
  /**
   * The user the caller believes is sending.
   *
   * Treated as the *acting* user. The outreach itself is always attributed to
   * the lead's current owner, so an admin acting for a member cannot silently
   * take credit — or use their own sender.
   */
  sentById: string
  scheduledAt?: Date
  variables?: Record<string, string>
  /** Which pipeline this came from, for metrics and attribution. */
  source?: EmailSource
  /**
   * Stable key for one logical send. Callers that can derive one should, so a
   * repeat cannot produce a second message.
   */
  idempotencyKey?: string
}

export type SendEmailResult = {
  success: boolean
  emailLogId?: string
  error?: string
  messageId?: string
  provider?: Provider
  /** Machine-readable refusal, so callers can react rather than guess. */
  reason?: string
  /** Provider-supplied minimum wait before retrying, when it gave one. */
  retryAfterMs?: number
  /** True when the provider outcome is unknown and must not be retried. */
  uncertain?: boolean
}

export async function sendEmail(options: SendEmailOptions): Promise<SendEmailResult> {
  if ('campaignId' in options && options.campaignId) {
    return { success: false, reason: 'CAMPAIGN_RETIRED', error: 'Use Batches in Outreach.' }
  }
  // Resolve the workspace and owner from the lead.
  const lead = await prisma.lead.findUnique({
    where: { id: options.leadId },
    select: { id: true, ownerId: true, workspaceId: true, brandId: true },
  })
  if (!lead) return { success: false, error: 'Lead not found', reason: 'LEAD_NOT_FOUND' }

  const result = await dispatchOutreach({
    workspaceId: lead.workspaceId,
    // Like the owner and the workspace, the brand is read from the lead rather
    // than accepted from the caller.
    brandId: lead.brandId,
    ownerId: lead.ownerId,
    actingUserId: options.sentById === lead.ownerId ? null : options.sentById,
    leadId: lead.id,
    senderAccountId: options.senderAccountId,
    subject: options.subject,
    body: options.body,
    source: options.source ?? EmailSource.MANUAL,
    idempotencyKey: options.idempotencyKey ?? `legacy:${crypto.randomUUID()}`,
  })

  return {
    success: result.ok,
    emailLogId: result.emailLogId,
    messageId: result.providerMessageId,
    provider: result.provider,
    error: result.error,
    reason: result.reason,
    retryAfterMs: result.retryAfterMs,
    uncertain: result.outcome === 'UNCERTAIN',
  }
}

/** Deterministic key for one retry attempt of one original message. */
export function retryIdempotencyKey(emailLogId: string, attempt: number): string {
  return `retry:${emailLogId}:${attempt}`
}
