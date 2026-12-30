import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(`import * as Effect from "effect/Effect";\n${source}`, {
    "sbx/no-shared-lookups": "error",
  });

describe("sbx/no-shared-lookups", () => {
  it("reports Effect's Cache", () => {
    const linted = lint(
      'import * as Cache from "effect/Cache";\nexport const made = Cache.make;\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("makeSettledCache");
  });

  it("reports Effect.cachedWithTTL", () => {
    expect(
      lint("export const token = Effect.cachedWithTTL(Effect.succeed(1), 1000);\n").failed,
    ).toBe(true);
  });

  it("reports Effect's Semaphore", () => {
    const linted = lint(
      'import * as Semaphore from "effect/Semaphore";\nexport const made = Semaphore.make;\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("pg_advisory_xact_lock");
  });

  it("allows other Effect members", () => {
    expect(lint("export const one = Effect.succeed(1);\n").failed).toBe(false);
  });
});
