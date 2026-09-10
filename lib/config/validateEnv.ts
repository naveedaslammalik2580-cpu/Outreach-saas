import { assertSafeDatabaseRoles } from './databaseRoles'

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
  //   INBOUND_EMAIL_ADDRESS → Reply-To silently omitted; inbound reply tracking broken
  const required = [
    'DATABASE_URL',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'NEXT_PUBLIC_APP_URL',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL',
    'RESEND_WEBHOOK_SECRET',
    'BREVO_API_KEY',
    'INBOUND_EMAIL_ADDRESS',
    // M-09: ENCRYPTION_KEY is required by lib/security/encryption.ts — absence
    // causes AES-256-GCM encrypt/decrypt to throw at runtime.
    'ENCRYPTION_KEY',
  ]

  const missing: string[] = required.filter((v) => !process.env[v])

  // Conditional: if Brevo is configured as a campaign provider its webhook secret is also required
  // (verifyBrevoSignature() rejects all webhook events in prod without it)
  if (process.env.BREVO_API_KEY && !process.env.BREVO_WEBHOOK_SECRET) {
    missing.push('BREVO_WEBHOOK_SECRET (BREVO_API_KEY is set but webhook secret is missing)')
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
