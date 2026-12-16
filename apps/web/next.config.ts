import type { NextConfig } from 'next';
import { resolve } from 'path';

const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  // The production image sets NEXT_OUTPUT=standalone for a self-contained server bundle.
  // It is opt-in because the standalone copy step needs symlink rights that Windows dev machines lack.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: resolve(__dirname, '../..'),
  // In production Caddy routes /api and /ws straight to the API; this rewrite serves local development.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/api/:path*` }];
  },
};

export default config;
