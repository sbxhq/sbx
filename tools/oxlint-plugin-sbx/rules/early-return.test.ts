import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/early-return": "error" });

describe("sbx/early-return", () => {
  it("reports a returning if nested in a returning if", () => {
    const linted = lint(
      "export const pick = (a?: number, b?: boolean) => {\n" +
        "  if (a !== undefined) {\n" +
        "    if (b) {\n" +
        "      console.log(a);\n" +
        "      return a + 1;\n" +
        "    }\n" +
        "    return a;\n" +
        "  }\n" +
        "  return 0;\n" +
        "};\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("early-return");
  });

  it("allows the same logic with early returns", () => {
    expect(
      lint(
        "export const pick = (a?: number, b?: boolean) => {\n" +
          "  if (a === undefined) return 0;\n" +
          "  if (!b) return a;\n" +
          "  return a + 1;\n" +
          "};\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a one-line guard inside a branch", () => {
    expect(
      lint(
        "export const pick = (a?: number, b?: boolean) => {\n" +
          "  if (a !== undefined) {\n" +
          "    if (b) return a + 1;\n" +
          "    return a;\n" +
          "  }\n" +
          "  return 0;\n" +
          "};\n",
      ).failed,
    ).toBe(false);
  });

  it("reports a braced bare return nested in a returning if", () => {
    const linted = lint(
      "export const save = (renamed: boolean, a: number, b: number) => {\n" +
        "  if (!renamed) {\n" +
        "    if (\n" +
        "      a === b &&\n" +
        "      a > 0\n" +
        "    ) {\n" +
        "      return;\n" +
        "    }\n" +
        "    return a;\n" +
        "  }\n" +
        "  return b;\n" +
        "};\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("early-return");
  });

  it("allows the same logic with the condition named and the returns flat", () => {
    expect(
      lint(
        "export const save = (renamed: boolean, a: number, b: number) => {\n" +
          "  const unchanged = a === b && a > 0;\n" +
          "  if (!renamed && unchanged) return;\n" +
          "  if (!renamed) return a;\n" +
          "  return b;\n" +
          "};\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a one-line bare return guard inside a branch", () => {
    expect(
      lint(
        "export const save = (renamed: boolean, a: number, b: number) => {\n" +
          "  if (!renamed) {\n" +
          "    if (a === b) return;\n" +
          "    return a;\n" +
          "  }\n" +
          "  return b;\n" +
          "};\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a nested if that doesn't return", () => {
    expect(
      lint(
        "export const pick = (a?: number, b?: boolean) => {\n" +
          "  let c = 0;\n" +
          "  if (a !== undefined) {\n" +
          "    if (b) c = 1;\n" +
          "    return a + c;\n" +
          "  }\n" +
          "  return c;\n" +
          "};\n",
      ).failed,
    ).toBe(false);
  });
});
