import js from "@eslint/js";
import tseslint from "typescript-eslint";

export const config = [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["dist/**", ".next/**", "out/**", "coverage/**", "node_modules/**"],
  },
];

export default config;
