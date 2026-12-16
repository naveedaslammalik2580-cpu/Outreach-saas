import { prisma } from '@/lib/db/client'
import { sendViaBrevo } from './providers/brevo'
import { sendViaResend } from './providers/resend'
import { sendViaGmail } from './providers/gmail'
import { validateEmail } from './validateEmail'
import type { ProviderSendOptions, ProviderSendResult } from './providers/brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export type Provider = 'brevo' | 'resend' | 'gmail'

export interface SendEmailInput extends ProviderSendOptions {
  /** Override automatic provider selection for this send only */
  forceProvider?: Provider | 'auto'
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
   * Human-readable detail for a refusal, except 'quota_exhausted', which is
   * the machine-readable reason callers branch on. The matching code for the
   * other refusals ('invalid_recipient', 'suppressed',
   * 'suppression_check_failed', 'missing_workspace_context') is in `error`.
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
// Sends are counted in `EmailUsage`, one row per provider and period, and only
// when the provider accepted the message. Periods are UTC:
//   brevo   'YYYY-MM-DD'             daily cap   BREVO_DAILY_LIMIT   (300)
//   resend  'YYYY-MM-DD' + 'YYYY-MM' daily cap   RESEND_DAILY_LIMIT  (100)
//                                    monthly cap RESEND_MONTHLY_LIMIT (3000)
// A counter rather than a count of EmailLog rows: it is one indexed read, and
// it also covers account email (verification, password reset), which goes out
// through Resend and uses the same allowance but writes no EmailLog.

const dayKey = (at = new Date()): string => at.toISOString().slice(0, 10) // YYYY-MM-DD (UTC)
const monthKey = (at = new Date()): string => at.toISOString().slice(0, 7) // YYYY-MM (UTC)

async function getUsageCount(provider: Provider, periodKey: string): Promise<number> {
  try {
    const row = await prisma.emailUsage.findUnique({
      where: { provider_periodKey: { provider, periodKey } },
    })
    return row?.count ?? 0
  } catch {
    return 0
  }
}

async function incrementPeriod(provider: Provider, periodKey: string): Promise<void> {
  await prisma.emailUsage.upsert({
    where: { provider_periodKey: { provider, periodKey } },
    update: { count: { increment: 1 } },
    create: { provider, periodKey, count: 1 },
  })
}

/**
 * Records one accepted send against a provider's allowance.
 *
 * Exported for senders outside this module — account email through Resend —
 * so every message that uses the allowance is counted. Best-effort: a failed
 * counter write must never turn a delivered email into a reported failure.
 */
export async function recordProviderUsage(provider: Provider, at = new Date()): Promise<void> {
  try {
    if (provider === 'gmail') return
    if (provider === 'brevo') {
      await incrementPeriod('brevo', dayKey(at))
    } else {
      await Promise.all([incrementPeriod('resend', dayKey(at)), incrementPeriod('resend', monthKey(at))])
    }
  } catch (err) {
    console.error('[sendEmail:recordProviderUsage]', err)
  }
}

// ─── Limit helpers ────────────────────────────────────────────────────────────

function limitFromEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export const brevoDailyLimit = () => limitFromEnv('BREVO_DAILY_LIMIT', 300)
export const resendDailyLimit = () => limitFromEnv('RESEND_DAILY_LIMIT', 100)
export const resendMonthlyLimit = () => limitFromEnv('RESEND_MONTHLY_LIMIT', 3000)

/** Why a provider cannot take a send right now, or null when it can. */
export async function providerUnavailable(provider: Provider, at = new Date()): Promise<string | null> {
  if (provider === 'gmail') return null // per-mailbox limits live on the sender account
  if (provider === 'brevo') {
    if (!process.env.BREVO_API_KEY) return 'Brevo is not configured'
    const used = await getUsageCount('brevo', dayKey(at))
    return used >= brevoDailyLimit() ? `Brevo daily limit reached (${used}/${brevoDailyLimit()})` : null
  }
  if (!process.env.RESEND_API_KEY) return 'Resend is not configured'
  const [today, month] = await Promise.all([
    getUsageCount('resend', dayKey(at)),
    getUsageCount('resend', monthKey(at)),
  ])
  if (today >= resendDailyLimit()) return `Resend daily limit reached (${today}/${resendDailyLimit()})`
  if (month >= resendMonthlyLimit()) return `Resend monthly limit reached (${month}/${resendMonthlyLimit()})`
  return null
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
 * Usage is recorded only on success.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailOutput> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  const { forceProvider = 'auto', workspaceId, senderAccountId, ...opts } = input

  // ── 1. Pre-send validation (does not count against usage) ────────────────
  const validation = await validateEmail(opts.to)
  if (!validation.valid) {
    console.warn('[sendEmail] invalid recipient:', opts.to, validation.reason)
    return { success: false, error: 'invalid_recipient', reason: validation.reason }
  }

  // ── 2. Suppression check (does not count against usage) ──────────────────
  // Fail closed. Suppression is the record that a person asked not to be
  // mailed (or bounced/complained); if it cannot be checked — no workspace
  // context, or the database read fails — the message is not sent. The
  // caller records the failure, and a later retry re-checks from scratch.
  if (!workspaceId?.trim()) {
    console.error('[sendEmail] outreach send without workspaceId refused:', opts.to)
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
      console.info('[sendEmail] suppressed recipient:', recipientNormalised, suppressed.reason)
      return {
        success: false,
        error: 'suppressed',
        reason: `Address is suppressed (${suppressed.reason})`,
      }
    }
  } catch (err) {
    console.error('[sendEmail] suppression check failed; not sending:', err)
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
    const connection = await prisma.mailboxConnection.findFirst({
      where: { senderAccountId, workspaceId },
      select: { id: true, status: true },
    }).catch(() => null)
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

  // ── 3. Candidates in order, skipping any provider at its limit ───────────
  const order: Provider[] =
    forceProvider === 'auto' || forceProvider === 'gmail' ? ['brevo', 'resend'] : [forceProvider]
  const skipped: string[] = []
  const candidates: Provider[] = []
  for (const provider of order) {
    const unavailable = await providerUnavailable(provider)
    if (unavailable) skipped.push(unavailable)
    else candidates.push(provider)
  }

  if (candidates.length === 0) {
    return {
      success: false,
      reason: 'quota_exhausted',
      error: `No email provider can send right now: ${skipped.join('; ')}.`,
    }
  }

  // ── 4. Send, failing over only on a definite rejection ───────────────────
  const errors: string[] = []
  let last: Provider = candidates[0]!
  for (const provider of candidates) {
    last = provider
    const result = await tryProvider(provider, opts)
    if (result.success) {
      await recordProviderUsage(provider)
      return { success: true, provider, providerMessageId: result.providerMessageId }
    }
    if (result.ambiguous) {
      console.warn(`[sendEmail] ${provider} outcome unknown (${result.error}); not failing over`)
      return { success: false, provider, error: result.error, ambiguous: true }
    }
    errors.push(`${provider === 'brevo' ? 'Brevo' : provider === 'gmail' ? 'Gmail' : 'Resend'}: ${result.error ?? 'send failed'}`)
    const next = candidates[candidates.indexOf(provider) + 1]
    if (next) console.warn(`[sendEmail] ${provider} failed (${result.error}); trying ${next}`)
  }

  return {
    success: false,
    provider: last,
    error: candidates.length > 1 ? `Both providers failed. ${errors.join(' | ')}` : errors[0],
  }
}
