import base from "@repo/eslint-config/next";
import { designRestrictions } from "./eslint/design-rules.mjs";
import { noRawErrorMessage } from "./eslint/error-rules.mjs";

export default [
  ...base,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/design-tokens.ts",
      "src/**/*.test.{ts,tsx}",
      "src/__tests__/**",
      // The marketing site follows its own visual language and is restyled in the
      // marketing track (not yet in .planning/ROADMAP.md). Exempt until that track lands.
      "src/components/marketing/**",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...designRestrictions],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/__tests__/**"],
    plugins: { codec: { rules: { "no-raw-error-message": noRawErrorMessage } } },
    rules: { "codec/no-raw-error-message": "error" },
  },
];
