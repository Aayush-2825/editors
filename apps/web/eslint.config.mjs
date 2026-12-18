import base from "@repo/eslint-config/next";
import { designRestrictions } from "./eslint/design-rules.mjs";

export default [
  ...base,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/design-tokens.ts", "src/**/*.test.{ts,tsx}", "src/__tests__/**"],
    rules: {
      "no-restricted-syntax": ["error", ...designRestrictions],
    },
  },
];
