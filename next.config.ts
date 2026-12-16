import type { NextConfig } from "next";

const noStore = [{ key: "Cache-Control", value: "no-store, must-revalidate" }];

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite"],
  devIndicators: { position: "bottom-right" },
  outputFileTracingIncludes: {
    "/api/**/*": ["./data/seed.json"],
  },
  // Cache busting across deploys: asset URLs carry ?dpl=<id>, and a client on an
  // older deployment does a full reload instead of mixing old and new code.
  deploymentId: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || undefined,
  async headers() {
    // Hashed files under /_next/static are cached forever by Next.js itself.
    // Pages and API responses must never be served stale after a deploy.
    return [
      { source: "/", headers: noStore },
      { source: "/login", headers: noStore },
      { source: "/contacts/:path*", headers: noStore },
      { source: "/calendar", headers: noStore },
      { source: "/api/:path*", headers: noStore },
    ];
  },
};

export default nextConfig;
