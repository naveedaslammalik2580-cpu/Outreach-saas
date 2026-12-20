import { prisma } from '@/lib/db/client'
import { sendViaBrevo } from './providers/brevo'
import { sendViaResend } from './providers/resend'
import { sendViaGmail } from './providers/gmail'
import { validateEmail } from './validateEmail'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'
import type { ProviderSendOptions, ProviderSendResult } from './providers/brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export type Provider = 'brevo' | 'resend' | 'gmail'

export interface SendEmailInput extends ProviderSendOptions {
  /** Override automatic provider selection for this send only */
  forceProvider?: Provider | 'auto' | 'mailbox'
  /**
   * The workspace this outreach belongs to. Required: suppression is
   * workspace-scoped, so a send without it cannot be checked and is refused
   * rather than sent unchecked. Account/transactional email does not use
   * this entry point (see lib/email/transactional.ts).
   */
  workspaceId: string
  /**
   * The sender identity for this send. When it has a CONNECTED Gmail mailbox,
   * the message goes through that mailbox alone — no Brevo/Resend fallback,
   * so an uncertain Gmail outcome can never become a duplicate.
   */
  senderAccountId?: string
}

export interface SendEmailOutput {
  success: boolean
  provider?: Provider
  providerMessageId?: string
  error?: string
  /**
   * Human-readable detail for a refusal, except 'quota_exhausted' and
   * 'usage_check_failed', which are the machine-readable reasons callers
   * branch on. The matching code for the other refusals
   * ('invalid_recipient', 'suppressed', 'suppression_check_failed',
   * 'missing_workspace_context') is in `error`.
   */
  reason?: string
  /**
   * The provider call ended without a definite answer, so the message may have
   * been delivered. The other provider is deliberately not tried.
   */
  ambiguous?: boolean
}

// ─── Usage tracking ──────────────────────────────────────────────────────────
//
// Sends are counted in `EmailUsage`, in two scopes at once:
//
//   workspace row   workspaceId = the sending workspace — the per-tenant cap
//   global row      workspaceId = NULL — the whole provider account's cap,
//                   kept as a second guard so the sum of all tenants (plus
//                   account email) can never exceed what the provider allows
//
// Periods are UTC:
//   brevo   'YYYY-MM-DD'             daily cap   BREVO_DAILY_LIMIT   (300)
//   resend  'YYYY-MM-DD' + 'YYYY-MM' daily cap   RESEND_DAILY_LIMIT  (100)
//                                    monthly cap RESEND_MONTHLY_LIMIT (3000)
// Per-workspace caps default to the matching global cap and are lowered with
// WORKSPACE_BREVO_DAILY_LIMIT / WORKSPACE_RESEND_DAILY_LIMIT /
// WORKSPACE_RESEND_MONTHLY_LIMIT. Setting them below the global caps is what
// stops one tenant exhausting the shared provider allowance for everyone
// else; the default preserves today's single-workspace behaviour exactly.
//
// Counting is a *reservation*, taken before the provider call, not an
// increment after it: check-then-send-then-increment lets concurrent sends
// all pass the check and overshoot the cap. Each bucket is reserved with a
// conditional update (`count < limit`) — one atomic statement per counter
// row — and a refusal on a later bucket releases the earlier ones, so no
// cap can be overshot and no partial reservation is left behind. A definite
// provider rejection releases the reservation (a rejected send never
// counted, and still does not); an ambiguous outcome keeps it, because the
// message may have been accepted. A usage read that fails is treated as "cannot verify"
// and the provider is skipped — never as zero usage.

const dayKey = (at = new Date()): string => at.toISOString().slice(0, 10) // YYYY-MM-DD (UTC)
const monthKey = (at = new Date()): string => at.toISOString().slice(0, 7) // YYYY-MM (UTC)

function limitFromEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export const brevoDailyLimit = () => limitFromEnv('BREVO_DAILY_LIMIT', 300)
export const resendDailyLimit = () => limitFromEnv('RESEND_DAILY_LIMIT', 100)
export const resendMonthlyLimit = () => limitFromEnv('RESEND_MONTHLY_LIMIT', 3000)
export const workspaceBrevoDailyLimit = () =>
  limitFromEnv('WORKSPACE_BREVO_DAILY_LIMIT', brevoDailyLimit())
export const workspaceResendDailyLimit = () =>
  limitFromEnv('WORKSPACE_RESEND_DAILY_LIMIT', resendDailyLimit())
export const workspaceResendMonthlyLimit = () =>
  limitFromEnv('WORKSPACE_RESEND_MONTHLY_LIMIT', resendMonthlyLimit())

/** One counter row a send must fit inside, with the cap that governs it. */
interface UsageBucket {
  /** Null is the global (whole provider account) row. */
  workspaceId: string | null
  provider: Provider
  periodKey: string
  limit: number
  /** Human-readable cap name, for refusal messages. */
  label: string
}

/**
 * The buckets one send through `provider` must fit inside, workspace first so
 * a refusal names the tenant cap before the global one. Without a workspace
 * (account email accounting) only the global buckets apply.
 */
function usageBuckets(
  provider: Provider,
  workspaceId: string | null,
  at = new Date(),
): UsageBucket[] {
  if (provider === 'gmail') return [] // per-mailbox limits live on the sender account
  const buckets: UsageBucket[] = []
  if (provider === 'brevo') {
    if (workspaceId) {
      buckets.push({
        workspaceId, provider, periodKey: dayKey(at),
        limit: workspaceBrevoDailyLimit(), label: 'Brevo workspace daily limit',
      })
    }
    buckets.push({
      workspaceId: null, provider, periodKey: dayKey(at),
      limit: brevoDailyLimit(), label: 'Brevo daily limit',
    })
    return buckets
  }
  if (workspaceId) {
    buckets.push(
      {
        workspaceId, provider, periodKey: dayKey(at),
        limit: workspaceResendDailyLimit(), label: 'Resend workspace daily limit',
      },
      {
        workspaceId, provider, periodKey: monthKey(at),
        limit: workspaceResendMonthlyLimit(), label: 'Resend workspace monthly limit',
      },
    )
  }
  buckets.push(
    {
      workspaceId: null, provider, periodKey: dayKey(at),
      limit: resendDailyLimit(), label: 'Resend daily limit',
    },
    {
      workspaceId: null, provider, periodKey: monthKey(at),
      limit: resendMonthlyLimit(), label: 'Resend monthly limit',
    },
  )
  return buckets
}

/**
 * Current count for one bucket. Throws on a database failure — callers fail
 * closed. Returning 0 here (the old behaviour) turned a DB hiccup into
 * unlimited sending.
 */
async function getUsageCount(bucket: UsageBucket): Promise<number> {
  const row = await prisma.emailUsage.findFirst({
    where: {
      workspaceId: bucket.workspaceId,
      provider: bucket.provider,
      periodKey: bucket.periodKey,
    },
    select: { count: true },
  })
  return row?.count ?? 0
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

/**
 * Makes sure the counter row exists so the conditional reservation update has
 * something to match. Losing the create race is fine — the winner's row is
 * the one both callers then contend on.
 */
async function ensureUsageRow(bucket: UsageBucket): Promise<void> {
  try {
    await prisma.emailUsage.create({
      data: {
        workspaceId: bucket.workspaceId,
        provider: bucket.provider,
        periodKey: bucket.periodKey,
        count: 0,
      },
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
  }
}

export type ProviderReservation =
  | { ok: true; buckets: UsageBucket[] }
  | { ok: false; error: string }

/**
 * Atomically reserves one send against the workspace and global caps.
 *
 * Each bucket is incremented with a conditional update (`count < limit`):
 * a single statement, so concurrent reservations serialise on the counter
 * row and the loser matches nothing — the cap cannot be overshot. Buckets
 * are taken workspace-first; if a later bucket (say the global cap) refuses,
 * the buckets already taken are released, leaving no partial reservation.
 * A crash mid-reservation can leak one bucket's count until the period
 * rolls over, which only makes the cap conservative. Throws on a database
 * failure — the caller must not send without a reservation.
 */
export async function reserveProviderUsage(
  provider: Provider,
  workspaceId: string,
  at = new Date(),
): Promise<ProviderReservation> {
  const buckets = usageBuckets(provider, workspaceId, at)
  for (const bucket of buckets) {
    if (bucket.limit <= 0) {
      return { ok: false, error: `${bucket.label} reached (0/${bucket.limit})` }
    }
  }
  const reserved: UsageBucket[] = []
  try {
    for (const bucket of buckets) {
      await ensureUsageRow(bucket)
      const { count } = await prisma.emailUsage.updateMany({
        where: {
          workspaceId: bucket.workspaceId,
          provider: bucket.provider,
          periodKey: bucket.periodKey,
          count: { lt: bucket.limit },
        },
        data: { count: { increment: 1 } },
      })
      if (count !== 1) {
        await releaseProviderUsage(reserved)
        const used = await getUsageCount(bucket).catch(() => bucket.limit)
        return { ok: false, error: `${bucket.label} reached (${used}/${bucket.limit})` }
      }
      reserved.push(bucket)
    }
  } catch (error) {
    await releaseProviderUsage(reserved)
    throw error
  }
  return { ok: true, buckets }
}

/**
 * Gives a reservation back after a definite provider rejection. Best-effort
 * and floored at zero: a failed release only leaves the cap slightly
 * conservative until the period rolls over, never negative.
 */
export async function releaseProviderUsage(buckets: UsageBucket[]): Promise<void> {
  for (const bucket of buckets) {
    try {
      await prisma.emailUsage.updateMany({
        where: {
          workspaceId: bucket.workspaceId,
          provider: bucket.provider,
          periodKey: bucket.periodKey,
          count: { gt: 0 },
        },
        data: { count: { decrement: 1 } },
      })
    } catch (err) {
      captureServerError(err, { area: 'sendEmail:releaseProviderUsage', workspaceId: bucket.workspaceId })
    }
  }
}

/**
 * Records one accepted send against a provider's global allowance.
 *
 * Exported for senders outside this module — account email through Resend —
 * so every message that uses the allowance is counted. Account email has no
 * workspace and is not reserved in advance (a password reset must go out);
 * it is counted here, after acceptance, against the global row only.
 * Best-effort: a failed counter write must never turn a delivered email into
 * a reported failure. Outreach sends do not use this — they reserve first
 * (see `reserveProviderUsage`) and keep the reservation on success.
 */
export async function recordProviderUsage(provider: Provider, at = new Date()): Promise<void> {
  try {
    for (const bucket of usageBuckets(provider, null, at)) {
      await ensureUsageRow(bucket)
      await prisma.emailUsage.updateMany({
        where: {
          workspaceId: bucket.workspaceId,
          provider: bucket.provider,
          periodKey: bucket.periodKey,
        },
        data: { count: { increment: 1 } },
      })
    }
  } catch (err) {
    captureServerError(err, { area: 'sendEmail:recordProviderUsage', provider })
  }
}

interface ProviderCheck {
  unavailable: string | null
  /** True when usage could not be read, as opposed to a cap being reached. */
  usageCheckFailed: boolean
}

/**
 * Why a provider cannot take a send right now, or null when it can. This is
 * the cheap pre-check that orders candidates; `reserveProviderUsage` is the
 * authoritative, atomic gate. A usage read failure fails closed.
 */
async function checkProvider(
  provider: Provider,
  workspaceId: string | null,
  at = new Date(),
): Promise<ProviderCheck> {
  if (provider === 'gmail') return { unavailable: null, usageCheckFailed: false }
  if (provider === 'brevo' && !process.env.BREVO_API_KEY) {
    return { unavailable: 'Brevo is not configured', usageCheckFailed: false }
  }
  if (provider === 'resend' && !process.env.RESEND_API_KEY) {
    return { unavailable: 'Resend is not configured', usageCheckFailed: false }
  }
  try {
    for (const bucket of usageBuckets(provider, workspaceId, at)) {
      const used = await getUsageCount(bucket)
      if (used >= bucket.limit) {
        return {
          unavailable: `${bucket.label} reached (${used}/${bucket.limit})`,
          usageCheckFailed: false,
        }
      }
    }
  } catch (err) {
    captureServerError(err, { area: 'sendEmail:providerUnavailable', workspaceId, provider })
    return {
      unavailable: `${provider === 'brevo' ? 'Brevo' : 'Resend'} usage could not be verified`,
      usageCheckFailed: true,
    }
  }
  return { unavailable: null, usageCheckFailed: false }
}

/** Why a provider cannot take a send right now, or null when it can. */
export async function providerUnavailable(
  provider: Provider,
  at = new Date(),
  workspaceId: string | null = null,
): Promise<string | null> {
  return (await checkProvider(provider, workspaceId, at)).unavailable
}

// ─── Core send with one retry on the other provider ──────────────────────────

async function tryProvider(
  provider: Provider,
  opts: ProviderSendOptions & { mailboxConnectionId?: string },
): Promise<ProviderSendResult> {
  if (provider === 'gmail') return sendViaGmail(opts)
  return provider === 'brevo' ? sendViaBrevo(opts) : sendViaResend(opts)
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Single entry point for all outreach email sends.
 *
 * Provider order:
 *   - `auto`: Brevo first, Resend as the fallback. A provider at its limit (or
 *     not configured) is skipped *before* any attempt, so a send goes straight
 *     to Resend once Brevo's daily allowance is used up.
 *   - a forced provider: only that one, with its limit still enforced — an
 *     explicit workspace choice is honoured, not silently overridden.
 *
 * Failover happens only on a definite rejection. An ambiguous failure (timeout,
 * dropped connection) returns immediately without trying the other provider:
 * the first one may have delivered, and sending again would duplicate the email.
 * When every candidate fails, the result is unsuccessful and the caller records
 * the EmailLog as FAILED (or UNCERTAIN when ambiguous).
 *
 * Usage is reserved atomically before the provider call — per workspace and
 * globally — kept on success or an ambiguous outcome, and released on a
 * definite rejection, so a rejected send still never counts.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailOutput> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  const { forceProvider = 'auto', workspaceId, senderAccountId, ...opts } = input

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

  // ── 2b. Connected Gmail mailbox wins, alone ─────────────────────────────
  // A sender who connected their Gmail sends from their own mailbox. There
  // is deliberately no fallback: a definite Gmail rejection is reported, and
  // an ambiguous one is uncertain — neither is resent through Brevo/Resend.
  if (senderAccountId) {
    let connection: { id: string; status: string } | null
    try {
      connection = await prisma.mailboxConnection.findFirst({
        where: { senderAccountId, workspaceId },
        select: { id: true, status: true },
      })
    } catch (err) {
      // Fail closed: if we cannot tell whether this sender is Gmail-bound,
      // sending via Brevo/Resend could silently switch identity.
      captureServerError(err, { area: 'sendEmail:mailboxLookup', workspaceId, provider: 'gmail' })
      return {
        success: false,
        provider: 'gmail',
        error: 'gmail_connection_check_failed',
        reason: 'Gmail connection could not be verified, so the message was not sent.',
      }
    }
    if (connection && connection.status !== 'CONNECTED') {
      // A mailbox was connected once but is expired/revoked. Never fall back
      // silently to Brevo/Resend — the sender promised Gmail-only.
      return {
        success: false,
        provider: 'gmail',
        error: 'gmail_not_connected',
        reason: `Gmail is ${connection.status.toLowerCase()} for this sender. Reconnect Gmail to send; the message was not sent via another provider.`,
      }
    }
    if (connection && connection.status === 'CONNECTED') {
      const result = await tryProvider('gmail', { ...opts, mailboxConnectionId: connection.id })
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
  }

  // Mailbox-only mode: workspace chose Gmail mailbox sending. No connected
  // Gmail for this sender means refuse — never fall back to Brevo/Resend.
  if (forceProvider === 'mailbox') {
    return {
      success: false,
      provider: 'gmail',
      error: 'gmail_not_connected',
      reason: 'This workspace sends from Gmail mailboxes only. Connect Gmail for this sender; the message was not sent via another provider.',
    }
  }

  // ── 3. Candidates in order, skipping any provider at its limit ───────────
  const order: Provider[] =
    forceProvider === 'auto' || forceProvider === 'gmail' ? ['brevo', 'resend'] : [forceProvider]
  const skipped: string[] = []
  const candidates: Provider[] = []
  let usageCheckFailed = false
  for (const provider of order) {
    const check = await checkProvider(provider, workspaceId)
    if (check.unavailable) {
      skipped.push(check.unavailable)
      if (check.usageCheckFailed) usageCheckFailed = true
    } else candidates.push(provider)
  }

  if (candidates.length === 0) {
    return {
      success: false,
      reason: usageCheckFailed ? 'usage_check_failed' : 'quota_exhausted',
      error: `No email provider can send right now: ${skipped.join('; ')}.`,
    }
  }

  // ── 4. Reserve, send, fail over only on a definite rejection ────────────
  // The reservation is the atomic cap gate: taken before the provider call,
  // kept on success and on an ambiguous outcome (the message may have been
  // accepted), released only on a definite rejection.
  const errors: string[] = []
  let attempted = false
  let last: Provider = candidates[0]!
  for (const provider of candidates) {
    last = provider
    let reservation: ProviderReservation
    try {
      reservation = await reserveProviderUsage(provider, workspaceId)
    } catch (err) {
      // No reservation, no send. The other candidate faces the same database,
      // but trying it costs nothing and keeps the refusal accurate.
      captureServerError(err, { area: 'sendEmail:usageReservation', workspaceId, provider })
      usageCheckFailed = true
      skipped.push(`${provider === 'brevo' ? 'Brevo' : 'Resend'} usage could not be verified`)
      continue
    }
    if (!reservation.ok) {
      // The cap filled between the pre-check and the reservation.
      skipped.push(reservation.error)
      continue
    }

    attempted = true
    const result = await tryProvider(provider, opts)
    if (result.success) {
      return { success: true, provider, providerMessageId: result.providerMessageId }
    }
    if (result.ambiguous) {
      console.warn(`[sendEmail] ${provider} outcome unknown (${result.error}); not failing over`)
      return { success: false, provider, error: result.error, ambiguous: true }
    }
    await releaseProviderUsage(reservation.buckets)
    errors.push(`${provider === 'brevo' ? 'Brevo' : provider === 'gmail' ? 'Gmail' : 'Resend'}: ${result.error ?? 'send failed'}`)
    const next = candidates[candidates.indexOf(provider) + 1]
    if (next) console.warn(`[sendEmail] ${provider} failed (${result.error}); trying ${next}`)
  }

  if (!attempted) {
    return {
      success: false,
      provider: last,
      reason: usageCheckFailed ? 'usage_check_failed' : 'quota_exhausted',
      error: `No email provider can send right now: ${skipped.join('; ')}.`,
    }
  }
  return {
    success: false,
    provider: last,
    error:
      (candidates.length > 1 ? `Both providers failed. ${errors.join(' | ')}` : errors[0]) +
      (skipped.length ? ` (${skipped.join('; ')})` : ''),
  }
}
