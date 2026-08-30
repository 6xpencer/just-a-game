import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Hide the floating Next.js DevTools icon (bottom-left corner)
  devIndicators: false,
  // ---- deploy hardening: the deployed app is read-only -------------------
  // No source maps in production builds — shipped JS is minified & immutable,
  // nothing on the server is writable at runtime (all player data lives in
  // each browser's localStorage; static chunks are served cache-immutable).
  productionBrowserSourceMaps: false,
};

export default nextConfig;
