import { serverApp } from "@repo/eslint-config/server-app";

export default [
  ...serverApp({
    globalRepoModules: [
      // Auth
      "src/middleware/auth-tenant.ts",
      "src/routes/me.ts",
      "src/routes/onboarding.ts",
      // Platform
      "src/routes/platform.ts",
      "src/scripts/seed.ts",
      "src/scripts/seed-admin.ts",
    ],
  }),
  {
    files: ["test/**/*.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly", URL: "readonly" } },
  },
];
