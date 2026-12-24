/**
 * Who may send through which sender, and whether a lead may be contacted.
 *
 * One authority, used by every sending path: approved sequences, one-off
 * manual messages and retries. Only the owner may send
 * through a connected Gmail mailbox.
 */
import { prisma } from '@/lib/db/client'
import { effectiveSenderDailyLimit, warmupDailyCap } from '@/lib/workflow/constants'
import { readSenderUsage, workspaceDay } from './quota'
import { principalBrandAccessWithin } from './brandAccess'

export type SenderRejection =
  | 'SENDER_NOT_FOUND'
  | 'SENDER_WRONG_WORKSPACE'
  | 'SENDER_WRONG_BRAND'
  | 'SENDER_NOT_ASSIGNED'
  | 'GMAIL_DISCONNECTED'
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
    dailyLimit: number
    warmupStatus: string
  }
  /** Enforced limit for this sender today: min(dailyLimit, warmup ramp). */
  dailyLimit?: number
  /** Sends already counted against that limit today, across all users. */
  dailyUsed?: number
}

/**
 * Confirms a sender may be used for one owner's outreach right now.
 *
 * The daily limit is checked here for a fast, friendly refusal; it is enforced
 * authoritatively by the capacity reservation at dispatch time, which is what
 * actually protects against concurrent workers.
 */
export async function checkSenderEligibility(input: {
  senderAccountId: string
  ownerId: string
  actingUserId?: string | null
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
      mailboxConnection: { select: { ownerId: true, status: true } },
      workspaceId: true,
      brandId: true,
      isActive: true,
      dailyLimit: true,
      warmupStatus: true,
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
  const mailbox = sender.mailboxConnection
  if (sender.ownerId !== input.ownerId || (mailbox && mailbox.ownerId !== input.ownerId) ||
      (input.actingUserId && input.actingUserId !== input.ownerId)) {
    return { ok: false, reason: 'SENDER_NOT_ASSIGNED', message: 'Only the Gmail owner can use this mailbox.' }
  }
  if (mailbox?.status !== 'CONNECTED') {
    return { ok: false, reason: 'GMAIL_DISCONNECTED', message: 'Connect or reconnect your Gmail mailbox before sending.' }
  }
  // Archived brands are not refused here — whether an archived brand may still
  // send is decided by the paths that start new work, not by the sender check.
  if (!await principalBrandAccessWithin(prisma, input.ownerId, input.workspaceId, sender.brandId, false)) {
    return {
      ok: false,
      reason: 'SENDER_NOT_ASSIGNED',
      message:
        'That sender account belongs to a brand this lead’s owner is not assigned to.',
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

  // Enforce the mailbox daily limit and warmup ramp across all sends.
  const dailyLimit = effectiveSenderDailyLimit(sender)
  const usage = await readSenderUsage(
    {
      workspaceId: input.workspaceId,
      senderAccountId: sender.id,
      day: workspaceDay(input.at ?? new Date(), input.timezone),
    },
    dailyLimit,
  )

  if (usage.used >= dailyLimit) {
    const rampBound = warmupDailyCap(sender.warmupStatus) < sender.dailyLimit
    return {
      ok: false,
      reason: 'SENDER_THRESHOLD_REACHED',
      message:
        `“${sender.name}” has already reached its daily limit of ${dailyLimit} sends today` +
        (rampBound ? ` (warmup ramp for a ${sender.warmupStatus.toLowerCase()} sender)` : '') +
        '. Choose another sender assigned to this user, or wait for the daily reset.',
      sender,
      dailyLimit,
      dailyUsed: usage.used,
    }
  }

  return { ok: true, sender, dailyLimit, dailyUsed: usage.used }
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

/** Only the mailbox owner can select a connected sender on an accessible brand. */
export async function listAssignedSenders(
  userId: string,
  workspaceId: string,
  brandId?: string | null,
  actorId = userId,
) {
  const brandIds = await usableBrandIds(userId, workspaceId)
  const senders = await prisma.senderAccount.findMany({
    where: {
      workspaceId,
      ownerId: userId,
      brandId: brandId ? { in: brandIds.includes(brandId) ? [brandId] : [] } : { in: brandIds },
    },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      warmupStatus: true,
      ownerId: true,
      mailboxConnection: { select: { ownerId: true, status: true } },
      brandId: true,
    },
    orderBy: { createdAt: 'asc' },
  })
  return senders.flatMap(({ ownerId, mailboxConnection, ...sender }) => {
    if (!mailboxConnection || ownerId !== userId || mailboxConnection.ownerId !== userId ||
        actorId !== userId || mailboxConnection.status !== 'CONNECTED') return []
    return [sender]
  })
}

/** Brands whose senders a user may use, archived ones included. */
async function usableBrandIds(userId: string, workspaceId: string): Promise<string[]> {
  const user = await prisma.user.findFirst({
    where: { id: userId, workspaceId },
    select: { role: true },
  })
  if (!user) return []
  if (user.role === 'ADMIN') {
    const brands = await prisma.brand.findMany({ where: { workspaceId }, select: { id: true } })
    return brands.map((b) => b.id)
  }
  const memberships = await prisma.brandMembership.findMany({
    where: { userId, workspaceId },
    select: { brandId: true },
  })
  return memberships.map((m) => m.brandId)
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
  const usable = await listAssignedSenders(ownerId, workspaceId, brandId)
  // A default carried over from another brand is not a default here: it would
  // send this brand's outreach under another brand's name.
  if (user?.defaultSenderAccountId) {
    if (usable.some((s) => s.id === user.defaultSenderAccountId)) return user.defaultSenderAccountId
  }

  // Fall back to the single active sender on this brand, if there is exactly
  // one — an unambiguous choice is not really a choice.
  const active = usable.filter((s) => s.isActive)
  return active.length === 1 ? (active[0]?.id ?? null) : null
}
