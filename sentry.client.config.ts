import * as Sentry from '@sentry/nextjs'

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NODE_ENV,

  // Capture 10% of traces in production; 100% in dev/staging for visibility
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,

  // Only initialize when a DSN is configured (local dev without Sentry is fine)
  enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),
})
