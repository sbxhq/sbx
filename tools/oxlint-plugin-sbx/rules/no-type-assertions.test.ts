import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-type-assertions": "error" });

describe("sbx/no-type-assertions", () => {
  it("reports an `as` assertion", () => {
    const linted = lint("const input: unknown = 1;\nexport const count = input as number;\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Decode data from outside the program with Effect Schema");
  });

  it("reports an angle-bracket assertion", () => {
    expect(lint("const input: unknown = 1;\nexport const count = <number>input;\n").failed).toBe(
      true,
    );
  });

  it("allows `as const`", () => {
    expect(lint("export const states = ['running', 'paused'] as const;\n").failed).toBe(false);
  });
});
