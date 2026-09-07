// @ts-check
const { withSentryConfig } = require('@sentry/nextjs')
const path = require('path')
const webpack = require('webpack')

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
  webpack(config, { dev }) {
    if (!dev) {
      const productionMockStub = path.resolve(__dirname, 'lib/mock/production.ts')
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(
        /^@\/lib\/mock\/(?:fetch|store)$/,
        productionMockStub,
      ))
    }
    return config
  },
}

module.exports = withSentryConfig(nextConfig, {
  // Suppress noisy Sentry build output
  silent: true,
  // Disable source map upload when DSN is not configured (local dev)
  disableServerWebpackPlugin: !process.env.NEXT_PUBLIC_SENTRY_DSN,
  disableClientWebpackPlugin: !process.env.NEXT_PUBLIC_SENTRY_DSN,
})
