import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(`import * as Effect from "effect/Effect";\n${source}`, {
    "sbx/no-effect-promise": "error",
  });

describe("sbx/no-effect-promise", () => {
  it("reports Effect.promise", () => {
    const linted = lint("export const pending = Effect.promise(() => fetch('/'));\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Use Effect.tryPromise");
  });

  it("allows Effect.tryPromise", () => {
    expect(
      lint("export const pending = Effect.tryPromise(() => fetch('/')).pipe(Effect.orDie);\n")
        .failed,
    ).toBe(false);
  });
});
