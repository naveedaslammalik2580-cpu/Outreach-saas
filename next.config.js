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
  // The unmatched-reply queue moved from its own admin page into the Replies
  // page's "Unmatched" tab. Old links and bookmarks land on the tab.
  async redirects() {
    return [
      { source: '/admin/unmatched-replies', destination: '/replies?tab=unmatched', permanent: true },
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
