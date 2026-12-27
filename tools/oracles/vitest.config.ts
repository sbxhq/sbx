import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

// The gap check runs Vitest itself from the repository root, the package that holds the code the
// oracles own, so the oracle files need a config of their own that finds them from there.
export default defineConfig({
  root: resolve(import.meta.dirname, "../.."),
  test: { environment: "node", include: ["tools/oracles/*.oracle.test.ts"] },
});
