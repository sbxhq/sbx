import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-satisfies": "error" });

describe("sbx/no-satisfies", () => {
  it("reports satisfies", () => {
    const linted = lint(
      "type Hello = { message: string };\nexport const hello = { message: 'hi' } satisfies Hello;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-satisfies");
  });

  it("allows an annotated variable", () => {
    expect(
      lint("type Hello = { message: string };\nexport const hello: Hello = { message: 'hi' };\n")
        .failed,
    ).toBe(false);
  });
});
