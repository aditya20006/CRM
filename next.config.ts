import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite"],
  devIndicators: { position: "bottom-right" },
  outputFileTracingIncludes: {
    "/api/**/*": ["./data/seed.json"],
  },
};

export default nextConfig;
