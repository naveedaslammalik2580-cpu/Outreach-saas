import { assertSafeDatabaseRoles } from './databaseRoles'
import { REPLY_ADDRESS_VAR, LEGACY_REPLY_ADDRESS_VAR } from '@/lib/email/replyAddress'

export function validateEnv(): void {
  const prod = process.env.NODE_ENV === 'production'

  // Which role each connection authenticates as is checked before the missing
  // -variable list below, because connecting as the schema owner is worse than
  // a missing variable: it starts successfully and silently disables every RLS
  // policy. Fatal in production, a warning elsewhere. Names variables, never
  // values.
  assertSafeDatabaseRoles({ strict: prod })

  // Unconditionally required — absence breaks a core prod flow:
  //   DATABASE_URL       → Prisma refuses to connect
  //   JWT_*_SECRET       → lib/auth/jwt.ts throws at module init (here for the aggregated message)
  //   NEXT_PUBLIC_APP_URL → all email links silently embed http://localhost:3000
  //   INBOUND_REPLY_ADDRESS → Reply-To silently omitted; inbound reply tracking broken
  //
  // Provider keys are conditional (finding 56): a Gmail-only deployment does
  // not need Brevo, and Resend is needed only while account email is enabled.
  //   RESEND_*  → transactional.ts (verify/reset/welcome) exclusively uses
  //               Resend; required unless TRANSACTIONAL_EMAIL_ENABLED=false
  //               is set explicitly, which is the operator saying account
  //               email is deliberately off.
  //   BREVO_API_KEY → campaign fallback provider; required unless the Gmail
  //               mailbox trio below is fully configured.
  const transactionalEnabled = process.env.TRANSACTIONAL_EMAIL_ENABLED !== 'false'
  const gmailVars = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ENCRYPTION_KEY']
  const gmailConfigured = gmailVars.every((v) => process.env[v]?.trim())

  const required = [
    'DATABASE_URL',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'NEXT_PUBLIC_APP_URL',
    ...(transactionalEnabled
      ? ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'RESEND_WEBHOOK_SECRET']
      : []),
    ...(gmailConfigured ? [] : ['BREVO_API_KEY']),
  ]

  const missing: string[] = required.filter((v) => !process.env[v]?.trim())

  // Tracking links are signed with TRACKING_SECRET; without it they fall
  // back to JWT_REFRESH_SECRET, coupling tracking to auth-token rotation.
  // Required in production, optional in dev.
  if (prod && !process.env.TRACKING_SECRET?.trim()) {
    missing.push('TRACKING_SECRET (required in production; signs open/click tracking links)')
  }

  // Account email must be an explicit decision in production, not a default:
  // unset used to mean "send" with no operator ever choosing it (finding 56).
  // Set TRANSACTIONAL_EMAIL_ENABLED=true to send, or =false to suppress.
  if (prod && process.env.TRANSACTIONAL_EMAIL_ENABLED === undefined) {
    missing.push(
      'TRANSACTIONAL_EMAIL_ENABLED (set explicitly: true to send account email, false to suppress it)',
    )
  }

  // JWT secrets: present is not enough. A short or shared secret makes every
  // token forgeable, and identical access/refresh secrets collapse the two
  // token types into one. Names only, never values, in the message.
  const accessSecret = process.env.JWT_ACCESS_SECRET ?? ''
  const refreshSecret = process.env.JWT_REFRESH_SECRET ?? ''
  if (accessSecret && accessSecret.length < 32) {
    missing.push('JWT_ACCESS_SECRET (must be at least 32 characters)')
  }
  if (refreshSecret && refreshSecret.length < 32) {
    missing.push('JWT_REFRESH_SECRET (must be at least 32 characters)')
  }
  if (accessSecret && accessSecret === refreshSecret) {
    missing.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET (must be different values)')
  }

  // The app URL ends up in every email link. It must parse, and in production
  // it must be a public https URL — a localhost or http value silently puts
  // broken/insecure links into reset and unsubscribe mail.
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (appUrl) {
    let parsed: URL | null = null
    try {
      parsed = new URL(appUrl)
    } catch {
      missing.push('NEXT_PUBLIC_APP_URL (must be a valid URL)')
    }
    if (parsed && prod) {
      const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
      if (parsed.protocol !== 'https:' || local) {
        missing.push('NEXT_PUBLIC_APP_URL (must be a public https URL in production)')
      }
    }
  }

  // The reply address is required, but either name satisfies it: a deployment
  // still carrying the old `INBOUND_EMAIL_ADDRESS` must keep booting rather than
  // fail startup over a rename. Reported under the canonical name so the fix is
  // to set that one.
  if (!process.env[REPLY_ADDRESS_VAR]?.trim() && !process.env[LEGACY_REPLY_ADDRESS_VAR]?.trim()) {
    missing.push(`${REPLY_ADDRESS_VAR} (or the legacy ${LEGACY_REPLY_ADDRESS_VAR})`)
  }

  // ENCRYPTION_KEY encrypts stored Gmail refresh tokens (AES-256-GCM in
  // lib/security/encryption.ts). It is required as part of the Gmail trio
  // below, not unconditionally: with Gmail unconfigured nothing is encrypted.
  // When present it must actually be 32 bytes of hex, not merely 64 chars.
  const encryptionKey = process.env.ENCRYPTION_KEY?.trim()
  if (encryptionKey && !/^[0-9a-fA-F]{64}$/.test(encryptionKey)) {
    missing.push('ENCRYPTION_KEY (set, but must be a 64-character hex string — 32 bytes)')
  }

  // Gmail mailbox connect is optional-until-enabled: with none of these set
  // the feature fails closed and Brevo/Resend sending is unchanged. A partial
  // set is a misconfiguration worth naming at startup.
  const gmailSet = gmailVars.filter((v) => process.env[v]?.trim())
  if (gmailSet.length > 0 && gmailSet.length < gmailVars.length) {
    missing.push(
      `Gmail mailbox connect is partly configured — set all of ${gmailVars.join(', ')} or none`,
    )
  }

  // Conditional: if Brevo is configured as a campaign provider its webhook secret is also required
  // (verifyBrevoSignature() rejects all webhook events in prod without it)
  if (process.env.BREVO_API_KEY && !process.env.BREVO_WEBHOOK_SECRET) {
    missing.push('BREVO_WEBHOOK_SECRET (BREVO_API_KEY is set but webhook secret is missing)')
  }

  // Set, but set to Resend's shared sandbox sender — the value .env.example
  // ships with. It passes the presence check above and then delivers only to
  // the address that owns the Resend account: every password reset and
  // verification mail to anyone else is accepted by us and dropped by Resend.
  if (process.env.RESEND_FROM_EMAIL?.trim().toLowerCase().endsWith('@resend.dev')) {
    const sandboxMsg =
      'RESEND_FROM_EMAIL is a resend.dev sandbox address. Resend delivers ' +
      'from it only to the Resend account owner, so password reset, verification and ' +
      'welcome email will not reach anyone else. Use an address on a verified domain, ' +
      'or set TRANSACTIONAL_EMAIL_ENABLED=false if account email is deliberately off.'
    // In production with account email enabled this is a silent lockout for
    // every user but the account owner: refuse to start (finding 56).
    // Elsewhere it stays a warning so local testing keeps working.
    if (prod && transactionalEnabled) {
      missing.push(sandboxMsg)
    } else {
      console.warn(`[validateEnv] ${sandboxMsg}`)
    }
  }

  // TRUSTED_PROXY decides whether forwarding headers may name the client IP
  // for rate limits (lib/api/request.ts). Unset is safe — headers are
  // ignored and per-email auth buckets still apply — but every client then
  // shares one IP bucket, which an operator behind a real proxy almost
  // certainly did not intend. Warn, never block: the fallback direction is
  // the safe one. A set-but-unrecognised value gets the same warning,
  // because it silently behaves as unset.
  const trustedProxy = process.env.TRUSTED_PROXY?.trim().toLowerCase()
  const trustedProxyKnown =
    trustedProxy !== undefined &&
    (['', 'none', 'false', 'true', 'vercel', 'cloudflare'].includes(trustedProxy) ||
      /^\d+$/.test(trustedProxy))
  if (prod && process.env.VERCEL !== '1' && !trustedProxy) {
    console.warn(
      '[validateEnv] TRUSTED_PROXY is unset: forwarding headers are ignored, so all ' +
        'clients share one IP rate-limit bucket. Set it to what sits in front of the ' +
        'app (vercel, cloudflare, a hop count, or true) — see .env.example.',
    )
  } else if (trustedProxy && !trustedProxyKnown) {
    console.warn(
      `[validateEnv] TRUSTED_PROXY="${trustedProxy}" is not a recognised value ` +
        '(vercel, cloudflare, a hop count, true, none); forwarding headers will be ignored.',
    )
  }

  if (missing.length === 0) return

  const msg =
    `[validateEnv] Missing required environment variables:\n` +
    missing.map((v) => `  • ${v}`).join('\n')

  if (prod) {
    throw new Error(msg)
  } else {
    console.warn(msg)
  }
}
