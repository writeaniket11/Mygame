const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ['pg'],
  env: {
    // "ws" when served by the long-running server (server/index.js),
    // "poll" on serverless hosts such as Vercel, which cannot hold WebSockets.
    NEXT_PUBLIC_LS_TRANSPORT: process.env.LS_TRANSPORT || (process.env.VERCEL ? 'poll' : 'ws'),
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};
export default nextConfig;
