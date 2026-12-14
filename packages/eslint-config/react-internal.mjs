import { config as baseConfig } from "./base.mjs";

export const config = [
  ...baseConfig,
  {
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@repo/db", "@repo/db/*", "@repo/auth", "@repo/auth/*", "@repo/storage", "@repo/storage/*", "@repo/billing", "@repo/billing/*", "@repo/domain", "@repo/domain/*", "@repo/authz", "@repo/authz/*"],
              message: "Frontend packages cannot import server-only workspace packages.",
            },
          ],
        },
      ],
    },
  },
];

export default config;
