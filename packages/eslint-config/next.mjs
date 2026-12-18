import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export const config = [
  ...nextVitals,
  ...nextTypescript,
  {
    ignores: [".next/**", "out/**", "build/**", "next-env.d.ts", "coverage/**"],
  },
  {
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@repo/db", "@repo/db/*", "@repo/auth", "@repo/auth/*", "@repo/storage", "@repo/storage/*", "@repo/billing", "@repo/billing/*", "@repo/domain", "@repo/domain/*", "@repo/authz", "@repo/authz/*", "drizzle-orm", "drizzle-orm/*", "pg", "pg/*"],
              message: "Frontend Next.js code cannot import server-only workspace packages.",
            },
          ],
        },
      ],
    },
  },
];

export default config;
