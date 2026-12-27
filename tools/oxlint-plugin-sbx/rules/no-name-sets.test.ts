import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-name-sets": "error" });

describe("sbx/no-name-sets", () => {
  it("reports a Set of string literals", () => {
    const linted = lint('export const names = new Set(["resizing", "snapshotting"]);\n');
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-name-sets");
  });

  it("reports a Set of a constant's members", () => {
    expect(
      lint(
        'const States = { A: "a", B: "b" } as const;\nexport const s = new Set([States.A, States.B]);\n',
      ).failed,
    ).toBe(true);
  });

  it("reports a Map of a record's entries", () => {
    expect(
      lint("const states = { a: 1 };\nexport const m = new Map(Object.entries(states));\n").failed,
    ).toBe(true);
  });

  it("reports an array of string literals searched with includes", () => {
    expect(
      lint(
        'export const ended = (state: string) => ["archived", "error", "cancelled"].includes(state);\n',
      ).failed,
    ).toBe(true);
  });

  it("allows includes on an array computed at run time", () => {
    expect(
      lint("export const has = (names: string[], name: string) => names.includes(name);\n").failed,
    ).toBe(false);
  });

  it("allows a Set of values computed at run time", () => {
    expect(
      lint("const ids = ['x'];\nexport const s = new Set(ids.map((id) => id.trim()));\n").failed,
    ).toBe(false);
  });
});
