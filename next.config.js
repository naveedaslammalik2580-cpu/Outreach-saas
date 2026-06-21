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
};

module.exports = nextConfig;
