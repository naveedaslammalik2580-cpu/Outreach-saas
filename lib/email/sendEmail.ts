import { prisma } from '@/lib/db/client'
import { sendViaBrevo } from './providers/brevo'
import { sendViaResend } from './providers/resend'
import { validateEmail } from './validateEmail'
import type { ProviderSendOptions, ProviderSendResult } from './providers/brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export type Provider = 'brevo' | 'resend'

export interface SendEmailInput extends ProviderSendOptions {
  /** Override automatic provider selection for this send only */
  forceProvider?: Provider | 'auto'
  /** workspaceId is required for suppression checks (added in Phase 2) */
  workspaceId?: string
}

export interface SendEmailOutput {
  success: boolean
  provider?: Provider
  providerMessageId?: string
  error?: string
  /** 'invalid_recipient' | 'suppressed' | undefined */
  reason?: string
}

// ─── Usage tracking ──────────────────────────────────────────────────────────

function brevoKey(): string {
  return new Date().toISOString().slice(0, 10) // YYYY-MM-DD
}

function resendKey(): string {
  return new Date().toISOString().slice(0, 7) // YYYY-MM
}

async function getUsageCount(provider: Provider): Promise<number> {
  const periodKey = provider === 'brevo' ? brevoKey() : resendKey()
  try {
    const row = await prisma.emailUsage.findUnique({
      where: { provider_periodKey: { provider, periodKey } },
    })
    return row?.count ?? 0
  } catch {
    return 0
  }
}

async function incrementUsage(provider: Provider): Promise<void> {
  const periodKey = provider === 'brevo' ? brevoKey() : resendKey()
  try {
    await prisma.emailUsage.upsert({
      where: { provider_periodKey: { provider, periodKey } },
      update: { count: { increment: 1 } },
      create: { provider, periodKey, count: 1 },
    })
  } catch (err) {
    console.error('[sendEmail:incrementUsage]', err)
  }
}

// ─── Limit helpers ────────────────────────────────────────────────────────────

function brevoLimit(): number {
  const env = process.env.BREVO_DAILY_LIMIT
  return env ? parseInt(env, 10) : 300
}

function resendLimit(): number {
  const env = process.env.RESEND_MONTHLY_LIMIT
  return env ? parseInt(env, 10) : 3000
}

async function brevoHasCapacity(): Promise<boolean> {
  if (!process.env.BREVO_API_KEY) return false
  const used = await getUsageCount('brevo')
  return used < brevoLimit()
}

async function resendHasCapacity(): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) return false
  const used = await getUsageCount('resend')
  return used < resendLimit()
}

// ─── Core send with one retry on the other provider ──────────────────────────

async function tryProvider(
  provider: Provider,
  opts: ProviderSendOptions,
): Promise<ProviderSendResult> {
  return provider === 'brevo' ? sendViaBrevo(opts) : sendViaResend(opts)
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Single entry point for all outreach email sends.
 * Order: forceProvider → workspace "auto" routing → Brevo (primary) → Resend (fallback).
 * Increments EmailUsage only on success.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailOutput> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  const { forceProvider = 'auto', workspaceId, ...opts } = input

  // ── 1. Pre-send validation (does not count against usage) ────────────────
  const validation = await validateEmail(opts.to)
  if (!validation.valid) {
    console.warn('[sendEmail] invalid recipient:', opts.to, validation.reason)
    return { success: false, error: 'invalid_recipient', reason: validation.reason }
  }

  // ── 2. Suppression check (does not count against usage) ──────────────────
  if (workspaceId) {
    const recipientLower = opts.to.toLowerCase()
    try {
      const suppressed = await prisma.emailSuppression.findUnique({
        where: { workspaceId_email: { workspaceId, email: recipientLower } },
        select: { reason: true },
      })
      if (suppressed) {
        console.info('[sendEmail] suppressed recipient:', recipientLower, suppressed.reason)
        return {
          success: false,
          error: 'suppressed',
          reason: `Address is suppressed (${suppressed.reason})`,
        }
      }
    } catch (err) {
      // DB error checking suppression — fail open so a DB hiccup doesn't block sends
      console.error('[sendEmail] suppression check failed:', err)
    }
  }

  // Resolve which provider to try first
  let primary: Provider | null = null
  let fallback: Provider | null = null

  if (forceProvider === 'brevo') {
    primary = 'brevo'
    // No fallback when explicitly forced
  } else if (forceProvider === 'resend') {
    primary = 'resend'
    // No fallback when explicitly forced
  } else {
    // auto: Brevo first, Resend fallback (capacity-aware)
    const brevoOk = await brevoHasCapacity()
    const resendOk = await resendHasCapacity()

    if (brevoOk) {
      primary = 'brevo'
      if (resendOk) fallback = 'resend'
    } else if (resendOk) {
      primary = 'resend'
    } else {
      return {
        success: false,
        error: 'All providers exhausted for this period. Check BREVO_DAILY_LIMIT and RESEND_MONTHLY_LIMIT.',
      }
    }
  }

  // Try primary
  const primaryResult = await tryProvider(primary, opts)
  if (primaryResult.success) {
    await incrementUsage(primary)
    return { success: true, provider: primary, providerMessageId: primaryResult.providerMessageId }
  }

  console.warn(`[sendEmail] ${primary} failed (${primaryResult.error}); trying fallback`)

  // Try fallback (only in auto mode — forced providers don't fall back)
  if (!fallback) {
    return { success: false, provider: primary, error: primaryResult.error }
  }

  const fallbackResult = await tryProvider(fallback, opts)
  if (fallbackResult.success) {
    await incrementUsage(fallback)
    return { success: true, provider: fallback, providerMessageId: fallbackResult.providerMessageId }
  }

  return {
    success: false,
    error: `Both providers failed. Brevo: ${primaryResult.error} | Resend: ${fallbackResult.error}`,
  }
}
