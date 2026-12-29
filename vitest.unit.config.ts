import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "."),
      "node:test": path.resolve(import.meta.dirname, "./tests/unit/nodeTestShim.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/*.test.ts", "tests/unit/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "./coverage/unit",
      include: ["ai/**/*.ts", "shared/**/*.ts", "server.ts"],
      exclude: ["**/*.d.ts"],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
        perFile: true,
      },
    },
  },
});
