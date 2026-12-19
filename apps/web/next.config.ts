import type { NextConfig } from 'next';

// Server-only proxy destination. API_PROXY_URL is the public HTTPS API in the
// free topology; API_INTERNAL_URL remains available for a paid private API.
// Browser code always calls the relative /api/v1 URL on its own origin.
const configuredTarget = process.env.API_PROXY_URL ?? process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
const parsedTarget = new URL(configuredTarget);
if (!['http:', 'https:'].includes(parsedTarget.protocol) || parsedTarget.username || parsedTarget.password
  || parsedTarget.pathname !== '/' || parsedTarget.search || parsedTarget.hash) {
  throw new Error('API proxy target must be an HTTP(S) origin without credentials, path, query or hash');
}
const apiProxyUrl = parsedTarget.origin;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiProxyUrl}/api/v1/:path*` }];
  },
};

export default nextConfig;
