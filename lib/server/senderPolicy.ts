/**
 * Who may send through which sender, and whether a lead may be contacted.
 *
 * One authority, used by every sending path: approved sequences, one-off
 * manual messages, campaigns and retries. Eligibility is always judged against
 * the **lead owner**, never against whoever is operating the UI — an admin
 * acting on a member's behalf must still use that member's sender and consume
 * that member's allowance.
 */
import { prisma } from '@/lib/db/client'
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'
import { readSenderUsage, workspaceDay } from './quota'

export type SenderRejection =
  | 'SENDER_NOT_FOUND'
  | 'SENDER_WRONG_WORKSPACE'
  | 'SENDER_WRONG_BRAND'
  | 'SENDER_NOT_ASSIGNED'
  | 'SENDER_INACTIVE'
  | 'SENDER_THRESHOLD_REACHED'

export interface SenderCheck {
  ok: boolean
  reason?: SenderRejection
  message?: string
  sender?: {
    id: string
    name: string
    email: string
    ownerId: string
    workspaceId: string
    brandId: string
  }
}

/**
 * Confirms a sender may be used for one owner's outreach right now.
 *
 * The threshold is checked here for a fast, friendly refusal; it is enforced
 * authoritatively by the capacity reservation at dispatch time, which is what
 * actually protects against concurrent workers.
 */
export async function checkSenderEligibility(input: {
  senderAccountId: string
  ownerId: string
  workspaceId: string
  /**
   * The brand the message will be sent as.
   *
   * Optional only so that callers with no brand in hand (a retry replaying an
   * old attempt) still work; every outreach path passes it, and when it is
   * present a sender from a different brand is refused. The stored `brandId`
   * is the authority — the email domain is never consulted, because two brands
   * may legitimately share a domain and one brand may use several.
   */
  brandId?: string | null
  timezone: string
  at?: Date
}): Promise<SenderCheck> {
  const sender = await prisma.senderAccount.findUnique({
    where: { id: input.senderAccountId },
    select: {
      id: true,
      name: true,
      email: true,
      ownerId: true,
      workspaceId: true,
      brandId: true,
      isActive: true,
    },
  })

  if (!sender) {
    return { ok: false, reason: 'SENDER_NOT_FOUND', message: 'Sender account not found.' }
  }
  if (sender.workspaceId !== input.workspaceId) {
    // Reported as not-found so a sender in another tenant is not confirmed to exist.
    return { ok: false, reason: 'SENDER_NOT_FOUND', message: 'Sender account not found.' }
  }
  if (input.brandId && sender.brandId !== input.brandId) {
    // Not-found, like the cross-workspace case: a sender belonging to a brand
    // the caller is not working in should not be confirmed to exist.
    return {
      ok: false,
      reason: 'SENDER_WRONG_BRAND',
      message: 'That sender belongs to a different brand.',
    }
  }
  if (sender.ownerId !== input.ownerId) {
    return {
      ok: false,
      reason: 'SENDER_NOT_ASSIGNED',
      message:
        'That sender account is not assigned to this lead’s owner. Choose one of their senders.',
      sender,
    }
  }
  if (!sender.isActive) {
    return {
      ok: false,
      reason: 'SENDER_INACTIVE',
      message: `“${sender.name}” is inactive. Ask an admin to activate it.`,
      sender,
    }
  }

  const usage = await readSenderUsage({
    workspaceId: input.workspaceId,
    userId: input.ownerId,
    senderAccountId: sender.id,
    day: workspaceDay(input.at ?? new Date(), input.timezone),
  })

  if (usage.used >= SENDER_DAILY_SUCCESS_THRESHOLD) {
    return {
      ok: false,
      reason: 'SENDER_THRESHOLD_REACHED',
      message:
        `“${sender.name}” has already reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today. ` +
        'Choose another sender assigned to this user, or wait for the daily reset.',
      sender,
    }
  }

  return { ok: true, sender }
}

export type LeadRejection =
  | 'LEAD_NOT_FOUND'
  | 'LEAD_UNSUBSCRIBED'
  | 'LEAD_SUPPRESSED'
  | 'LEAD_BOUNCED'
  | 'LEAD_COMPLAINED'
  | 'LEAD_INVALID'

export interface LeadCheck {
  ok: boolean
  reason?: LeadRejection
  message?: string
}

/**
 * Suppression checks that hold regardless of who owns the lead.
 *
 * Deliberately independent of duplicate-lead ownership: two members may each
 * own the same address, but an unsubscribe or complaint suppresses that address
 * for the whole workspace, so neither of them may contact it.
 */
export async function checkLeadSendable(input: {
  leadId: string
  workspaceId: string
  /** When given, the lead must belong to this brand. */
  brandId?: string | null
}): Promise<LeadCheck> {
  const lead = await prisma.lead.findFirst({
    where: {
      id: input.leadId,
      workspaceId: input.workspaceId,
      ...(input.brandId ? { brandId: input.brandId } : {}),
    },
    select: { id: true, email: true, normalizedEmail: true, unsubscribed: true, emailStatus: true },
  })
  if (!lead) return { ok: false, reason: 'LEAD_NOT_FOUND', message: 'Lead not found.' }
  if (!lead.email) return { ok: false, reason: 'LEAD_INVALID', message: 'Lead has no email address.' }
  if (lead.unsubscribed) {
    return { ok: false, reason: 'LEAD_UNSUBSCRIBED', message: 'This lead has unsubscribed.' }
  }
  if (lead.emailStatus === 'bounced') {
    return { ok: false, reason: 'LEAD_BOUNCED', message: 'A previous email to this address bounced.' }
  }
  if (lead.emailStatus === 'complained') {
    return {
      ok: false,
      reason: 'LEAD_COMPLAINED',
      message: 'This address reported a previous message as spam.',
    }
  }

  // Workspace-wide suppression list, keyed by address rather than by lead.
  const suppressed = await prisma.emailSuppression.findFirst({
    where: {
      workspaceId: input.workspaceId,
      email: lead.normalizedEmail || lead.email.toLowerCase(),
    },
    select: { id: true },
  })
  if (suppressed) {
    return { ok: false, reason: 'LEAD_SUPPRESSED', message: 'This address is on the suppression list.' }
  }

  return { ok: true }
}

/** Senders a member may choose from, within one brand when one is named. */
export async function listAssignedSenders(
  ownerId: string,
  workspaceId: string,
  brandId?: string | null,
) {
  return prisma.senderAccount.findMany({
    where: { ownerId, workspaceId, ...(brandId ? { brandId } : {}) },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      warmupStatus: true,
      brandId: true,
    },
    orderBy: { createdAt: 'asc' },
  })
}

/** The sender a batch or one-off should default to for an owner. */
export async function resolveDefaultSender(
  ownerId: string,
  workspaceId: string,
  brandId?: string | null,
): Promise<string | null> {
  const user = await prisma.user.findFirst({
    where: { id: ownerId, workspaceId },
    select: { defaultSenderAccountId: true },
  })
  if (user?.defaultSenderAccountId) {
    // A default carried over from another brand is not a default here: it would
    // send this brand's outreach under another brand's name.
    if (!brandId) return user.defaultSenderAccountId
    const inBrand = await prisma.senderAccount.findFirst({
      where: { id: user.defaultSenderAccountId, brandId },
      select: { id: true },
    })
    if (inBrand) return inBrand.id
  }

  // Fall back to a single active assigned sender in this brand, if there is
  // exactly one — an unambiguous choice is not really a choice.
  const assigned = await prisma.senderAccount.findMany({
    where: { ownerId, workspaceId, isActive: true, ...(brandId ? { brandId } : {}) },
    select: { id: true },
    take: 2,
  })
  return assigned.length === 1 ? (assigned[0]?.id ?? null) : null
}
