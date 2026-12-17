import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
    testTimeout: 15_000,
    hookTimeout: 60_000,
    // A lock-heavy review test has stalled past its budget under CI load (also on phase-4.5/setup); retry there.
    retry: process.env.CI ? 2 : 0,
  },
});
