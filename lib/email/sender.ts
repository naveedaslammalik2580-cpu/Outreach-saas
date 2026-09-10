/**
 * Compatibility adapter over the authoritative dispatch service.
 *
 * This module used to own delivery: it rendered, called the provider, then
 * incremented a per-account counter *after* the fact. That ordering let two
 * concurrent senders both pass the limit check, and it had no notion of the
 * shared per-user daily threshold, owner-scoped sender eligibility, suppression,
 * idempotency or uncertain outcomes.
 *
 * It now holds **no delivery or quota logic of its own**. Every call is
 * translated into `dispatchOutreach`, so the campaign, follow-up and retry paths
 * obey exactly the same rules as approved sequences and one-off sends.
 *
 * Kept rather than deleted because three callers still use this signature; it
 * is a translation layer, not a second pipeline.
 */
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
  campaignId?: string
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
  /** True when the provider outcome is unknown and must not be retried. */
  uncertain?: boolean
}

export async function sendEmail(options: SendEmailOptions): Promise<SendEmailResult> {
  // The lead is the source of truth for who owns this outreach and which
  // workspace it belongs to — never the caller's own identity.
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
    campaignId: options.campaignId,
    senderAccountId: options.senderAccountId,
    subject: options.subject,
    body: options.body,
    source: options.source ?? (options.campaignId ? EmailSource.CAMPAIGN : EmailSource.MANUAL),
    idempotencyKey: options.idempotencyKey ?? `legacy:${crypto.randomUUID()}`,
  })

  return {
    success: result.ok,
    emailLogId: result.emailLogId,
    messageId: result.providerMessageId,
    provider: result.provider,
    error: result.error,
    reason: result.reason,
    uncertain: result.outcome === 'UNCERTAIN',
  }
}

/** Deterministic key for one campaign message to one lead. */
export function campaignIdempotencyKey(campaignId: string, leadId: string): string {
  return `campaign:${campaignId}:${leadId}`
}

/** Deterministic key for one retry attempt of one original message. */
export function retryIdempotencyKey(emailLogId: string, attempt: number): string {
  return `retry:${emailLogId}:${attempt}`
}

/** Deterministic key for one manual follow-up task dispatch. */
export function followUpIdempotencyKey(followUpId: string): string {
  return `followup:${followUpId}`
}
