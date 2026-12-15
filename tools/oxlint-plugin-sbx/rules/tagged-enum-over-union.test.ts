import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/tagged-enum-over-union": "error" });

describe("sbx/tagged-enum-over-union", () => {
  it("reports a hand-written union of _tag cases", () => {
    const linted = lint(
      'export type Status =\n  | { readonly _tag: "Ready" }\n  | { readonly _tag: "Failed"; readonly message: string };\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("tagged-enum-over-union");
  });

  it("allows Data.TaggedEnum", () => {
    expect(
      lint(
        'import * as Data from "effect/Data";\nexport type Status = Data.TaggedEnum<{ Ready: {}; Failed: { readonly message: string } }>;\nexport const Status = Data.taggedEnum<Status>();\n',
      ).failed,
    ).toBe(false);
  });

  it("leaves a union whose tags name constants", () => {
    expect(
      lint(
        'const Events = { Ready: "Ready", Failed: "Failed" } as const;\nexport type Status =\n  | { readonly _tag: typeof Events.Ready }\n  | { readonly _tag: typeof Events.Failed };\n',
      ).failed,
    ).toBe(false);
  });

  it("allows a union that isn't of _tag cases", () => {
    expect(lint('export type Size = "small" | "large";\n').failed).toBe(false);
    expect(
      lint("export type Shape = { readonly width: number } | { readonly radius: number };\n")
        .failed,
    ).toBe(false);
  });
});
