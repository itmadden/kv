import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The admin panel and API are fully dynamic (session/API-key bound), so we
  // use classic dynamic rendering rather than Cache Components.
  cacheComponents: false,
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
