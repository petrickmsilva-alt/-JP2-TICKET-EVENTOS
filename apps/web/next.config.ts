import type { NextConfig } from 'next';

// This destination is used only by the Next server proxy. Browser code always
// calls the relative /api/v1 URL on its own origin.
const apiInternalUrl = (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001').replace(/\/$/u, '');

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiInternalUrl}/api/v1/:path*` }];
  },
};

export default nextConfig;
