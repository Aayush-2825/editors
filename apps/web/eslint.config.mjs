import { readFileSync } from "node:fs";
import base from "@repo/eslint-config/next";
import { designRestrictions } from "./eslint/design-rules.mjs";
import { noRawErrorMessage } from "./eslint/error-rules.mjs";
import { noBoxedLayout } from "./eslint/flat-rules.mjs";

/** Files older than the flat-layout rule, with how many boxes each had. It only gets shorter. */
const flatBaseline = JSON.parse(readFileSync(new URL("./eslint/flat-baseline.json", import.meta.url), "utf8"));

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
    plugins: {
      codec: { rules: { "no-raw-error-message": noRawErrorMessage, "no-boxed-layout": noBoxedLayout } },
    },
    rules: { "codec/no-raw-error-message": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    // The marketing site is exempt here for the same reason as above.
    ignores: ["src/**/*.test.{ts,tsx}", "src/__tests__/**", "src/components/marketing/**"],
    rules: { "codec/no-boxed-layout": ["error", { baseline: flatBaseline }] },
  },
];
