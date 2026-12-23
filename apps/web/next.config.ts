import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A share token opens the share, and an unsubscribe token stops someone's mails.
  // The development server prints every request, the proxied API ones included.
  // Any letter may be percent-encoded, as in the API's own rule (`apps/api/src/lib/request-log.ts`).
  logging: {
    incomingRequests: {
      ignore: [/(?:\/|%2f)(?:(?:s|%73|%53)(?:h|%68|%48)(?:a|%61|%41)(?:r|%72|%52)(?:e|%65|%45)|(?:u|%75|%55)(?:n|%6e|%4e)(?:s|%73|%53)(?:u|%75|%55)(?:b|%62|%42)(?:s|%73|%53)(?:c|%63|%43)(?:r|%72|%52)(?:i|%69|%49)(?:b|%62|%42)(?:e|%65|%45))(?:\/|%2f)/i],
    },
  },
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../../"),
  transpilePackages: ["@repo/ui", "@repo/shared", "@repo/auth-client"],
};

export default nextConfig;
