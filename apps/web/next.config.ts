import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A share token opens the share. The development server prints every request, the proxied API ones included.
  logging: { incomingRequests: { ignore: [/\/share\//] } },
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../../"),
  transpilePackages: ["@repo/ui", "@repo/shared", "@repo/auth-client"],
};

export default nextConfig;
