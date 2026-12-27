import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-promise-code": "error" });

describe("sbx/no-promise-code", () => {
  it("reports an async function and an async arrow", () => {
    const linted = lint("export async function pause(id: string) {\n  return id;\n}\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Effect.tryPromise");
    expect(lint("export const pause = async (id: string) => id;\n").failed).toBe(true);
  });

  it("reports an await at the top of a module", () => {
    expect(
      lint("const ready = Promise.resolve(1);\nexport const value = await ready;\n").failed,
    ).toBe(true);
  });

  it("reports new Promise and timers", () => {
    expect(
      lint(
        "export const delay = (ms: number) => new Promise<void>((resolve) => {\n  setTimeout(resolve, ms);\n});\n",
      ).failed,
    ).toBe(true);
    expect(lint("export const tick = () => globalThis.setInterval(() => 1, 10);\n").failed).toBe(
      true,
    );
  });

  it("allows Effect code and Promise.resolve as a value", () => {
    expect(
      lint(
        'import * as Effect from "effect/Effect";\nexport const delay = Effect.sleep("1 second");\nexport const answer = Effect.tryPromise(() => Promise.resolve(1));\n',
      ).failed,
    ).toBe(false);
  });
});
