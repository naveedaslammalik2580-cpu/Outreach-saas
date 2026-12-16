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
  //   RESEND_API_KEY      → transactional.ts (verify/reset/welcome) exclusively uses Resend
  //   RESEND_FROM_EMAIL   → silently sends from Resend sandbox (onboarding@resend.dev)
  //   RESEND_WEBHOOK_SECRET → webhook handler rejects every Resend event in prod without it
  //   BREVO_API_KEY       → brevo.ts throws at send time; missing key silently drops campaigns
  //   INBOUND_REPLY_ADDRESS → Reply-To silently omitted; inbound reply tracking broken
  const required = [
    'DATABASE_URL',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'NEXT_PUBLIC_APP_URL',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL',
    'RESEND_WEBHOOK_SECRET',
    'BREVO_API_KEY',
  ]

  const missing: string[] = required.filter((v) => !process.env[v])

  // The reply address is required, but either name satisfies it: a deployment
  // still carrying the old `INBOUND_EMAIL_ADDRESS` must keep booting rather than
  // fail startup over a rename. Reported under the canonical name so the fix is
  // to set that one.
  if (!process.env[REPLY_ADDRESS_VAR]?.trim() && !process.env[LEGACY_REPLY_ADDRESS_VAR]?.trim()) {
    missing.push(`${REPLY_ADDRESS_VAR} (or the legacy ${LEGACY_REPLY_ADDRESS_VAR})`)
  }

  // ENCRYPTION_KEY is deliberately NOT in the list above.
  //
  // `lib/security/encryption.ts` implements AES-256-GCM and reads the key, but
  // the Phase 8 audit found no code path that calls `encrypt`, `decrypt` or
  // `isEncrypted`. Requiring the variable was therefore blocking production
  // startup for a capability nothing currently uses.
  //
  // The module is kept — it is a correct primitive, and encrypting stored
  // sender credentials is a plausible near-term need — so the key is still
  // validated when present, and this becomes a hard requirement the moment
  // anything imports the module. To wire it up, move it into `required`.
  const encryptionKey = process.env.ENCRYPTION_KEY
  if (encryptionKey && encryptionKey.length !== 64) {
    missing.push('ENCRYPTION_KEY (set, but must be a 64-character hex string — 32 bytes)')
  }

  // Gmail mailbox connect is optional-until-enabled: with none of these set
  // the feature fails closed and Brevo/Resend sending is unchanged. A partial
  // set is a misconfiguration worth naming at startup.
  const gmailVars = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ENCRYPTION_KEY']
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
    console.warn(
      '[validateEnv] RESEND_FROM_EMAIL is a resend.dev sandbox address. Resend delivers ' +
        'from it only to the Resend account owner, so password reset, verification and ' +
        'welcome email will not reach anyone else. Use an address on a verified domain.',
    )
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
