import type { NextConfig } from "next";

// UI-08: the build's id and date, inlined for the About box (build-stamp.cjs).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { buildStamp } = require("./build-stamp.cjs") as {
  buildStamp: () => { id: string; date: string };
};
const stamp = buildStamp();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: {
    KULOKO_BUILD_ID: stamp.id,
    KULOKO_BUILD_DATE: stamp.date
  },
  experimental: {
    // Safety net when middleware runs on a route with a POST body (default 10MB).
    // /api/upload is omitted from middleware entirely (see middlewareMatcher.ts).
    middlewareClientMaxBodySize: "200mb",
  },
  webpack: (config, { dev }) => {
    if (dev) {
      // Prevent persistent cache corruption in this Windows dev environment.
      config.cache = false;
    }
    return config;
  }
};

export default nextConfig;
