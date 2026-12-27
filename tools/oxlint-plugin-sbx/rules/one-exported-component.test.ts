import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, filename = "people-card.tsx") =>
  lintFixture(source, { "sbx/one-exported-component": "error" }, filename);

describe("sbx/one-exported-component", () => {
  it("allows one exported component named after the file and private helpers", () => {
    expect(
      lint(
        "function Row() {\n  return null;\n}\nexport function PeopleCard() {\n  return Row();\n}\n",
      ).failed,
    ).toBe(false);
  });

  it("reports a second exported component", () => {
    const linted = lint(
      "export function PeopleCard() {\n  return null;\n}\nexport const Row = () => null;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Export one component per file");
  });

  it("reports a component named differently from the file", () => {
    const linted = lint("export function Members() {\n  return null;\n}\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("named after the file: PeopleCard");
  });

  it("allows a name's own capitals, as GitHub's", () => {
    expect(
      lint("export function GitHubMark() {\n  return null;\n}\n", "github-mark.tsx").failed,
    ).toBe(false);
  });

  it("ignores exported hooks and helpers", () => {
    expect(
      lint(
        "export const useThing = () => 1;\nexport function PeopleCard() {\n  return useThing();\n}\n",
      ).failed,
    ).toBe(false);
  });
});
