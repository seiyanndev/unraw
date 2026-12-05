import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Let browsers cache the 1.4 MB LibRaw engine for a day.
  async headers() {
    return [
      {
        source: '/vendor/libraw/:file*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }]
      }
    ];
  }
};

export default nextConfig;
