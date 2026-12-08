import { defineConfig } from "vitest/config";

// Database tests share one schema, so files run one at a time.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], fileParallelism: false, testTimeout: 20000 },
});
