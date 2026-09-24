// @ts-check
const { withSentryConfig } = require('@sentry/nextjs')
const path = require('path')
const webpack = require('webpack')

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Where the build output goes. Defaults to `.next`, so nothing changes for a
  // normal `npm run dev`, `npm run build` or `npm start`.
  //
  // It is overridable because every `next` process shares one build directory
  // regardless of its `--port`: starting a second dev server on another port to
  // try something out rewrites the first server's chunks, and the first server
  // then serves 404 for every asset it still believes it emitted. The page keeps
  // returning 200 while its CSS and JS are gone, which renders as raw unstyled
  // HTML and is easy to misread as a styling bug.
  //
  // Run a throwaway second server with its own directory instead:
  //   NEXT_DIST_DIR=.next-scratch npm run dev -- --port 3101
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  swcMinify: true,
  experimental: {
    typedRoutes: true,
    instrumentationHook: true,
  },
  images: {
    unoptimized: true,
  },
  // Pages that became tabs of another page. Old links and bookmarks land on the
  // tab. Only the list pages moved: `source` matches the exact path, so detail
  // pages such as /campaigns/[id] and /batches/[id] are untouched. Any query on
  // the old URL is carried over to the new one.
  async redirects() {
    return [
      // The unmatched-reply queue is the Replies page's "Unmatched" tab.
      { source: '/admin/unmatched-replies', destination: '/replies?tab=unmatched', permanent: true },
      // Outreach
      { source: '/batches', destination: '/outreach?tab=batches', permanent: true },
      { source: '/campaigns', destination: '/outreach?tab=campaigns', permanent: true },
      { source: '/followups', destination: '/outreach?tab=follow-ups', permanent: true },
      { source: '/emails', destination: '/outreach?tab=email-history', permanent: true },
      // Templates & Senders
      { source: '/templates', destination: '/resources?tab=templates', permanent: true },
      { source: '/sender-accounts', destination: '/resources?tab=senders', permanent: true },
      { source: '/signatures', destination: '/resources?tab=signatures', permanent: true },
      // Settings (admin)
      { source: '/brands', destination: '/settings?tab=brands', permanent: true },
      { source: '/team-performance', destination: '/settings?tab=performance', permanent: true },
      // The activity feed is a section of the dashboard.
      { source: '/activity', destination: '/dashboard', permanent: true },
    ]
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
