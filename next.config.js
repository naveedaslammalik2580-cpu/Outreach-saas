// @ts-check
const { withSentryConfig } = require('@sentry/nextjs')

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  swcMinify: true,
  experimental: {
    typedRoutes: true,
    instrumentationHook: true,
  },
  images: {
    unoptimized: true,
  },
}

module.exports = withSentryConfig(nextConfig, {
  // Suppress noisy Sentry build output
  silent: true,
  // Disable source map upload when DSN is not configured (local dev)
  disableServerWebpackPlugin: !process.env.NEXT_PUBLIC_SENTRY_DSN,
  disableClientWebpackPlugin: !process.env.NEXT_PUBLIC_SENTRY_DSN,
})
