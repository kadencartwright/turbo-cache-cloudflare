import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Each integration file runs its own local Worker; one at a time keeps ports and state apart.
    fileParallelism: false,
    pool: "forks",
  },
});
