import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/test/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
    // The suite contains several SQLite-heavy integration tests. Keeping the
    // worker count bounded avoids false timeouts on the shared Gitea runner
    // without serialising the complete test suite.
    maxWorkers: 2,
    // Integration fixtures apply every SQLite migration. Under shared-host
    // contention these can exceed Vitest's 5s default before the request runs.
    testTimeout: 15_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/test/**"],
      reporter: ["text", "json-summary"],
      thresholds: { statements: 70, branches: 60, functions: 70, lines: 70 },
    },
  },
});
