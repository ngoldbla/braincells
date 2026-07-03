import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Pure static export: deploys unchanged to Vercel Hobby, Cloudflare Pages,
  // or GitHub Pages. No server functions in the request path (PRD R15c/R16).
  output: 'export',
  // Static hosts serve directories, so emit `sheet/index.html` instead of
  // `sheet.html` — keeps deep links working without host-specific rewrites.
  trailingSlash: true,
  images: { unoptimized: true },
};

export default nextConfig;
