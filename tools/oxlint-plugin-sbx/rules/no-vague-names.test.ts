import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-vague-names": "error" });

describe("sbx/no-vague-names", () => {
  it("reports a vague variable name", () => {
    const linted = lint("export const found = [1].find((n) => n > 0);\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain('"found" doesn\'t say what this is');
  });

  it("reports a vague name in array destructuring", () => {
    expect(lint("const numbers = [1];\nexport const [result] = numbers;\n").failed).toBe(true);
  });

  it("reports vague names in object, default, rest and nested patterns", () => {
    expect(
      lint("const payload = { value: 1 };\nexport const { value: data } = payload;\n").failed,
    ).toBe(true);
    expect(lint("const numbers = [1];\nexport const [result = 0] = numbers;\n").failed).toBe(true);
    expect(lint("const numbers = [1];\nexport const [...items] = numbers;\n").failed).toBe(true);
    expect(
      lint("const payload = { a: { b: 1 } };\nexport const { a: { b: found } } = payload;\n")
        .failed,
    ).toBe(true);
  });

  it("checks bound names, not object keys", () => {
    expect(
      lint("const payload = { data: 1 };\nexport const { data: rowCount } = payload;\n").failed,
    ).toBe(false);
  });

  it("allows a name that says what the value is", () => {
    expect(lint("const numbers = [1];\nexport const [pendingInvitation] = numbers;\n").failed).toBe(
      false,
    );
  });

  it("reports row names, which say where a value came from instead of what it is", () => {
    expect(lint("export const [row] = [1];\n").failed).toBe(true);
    expect(lint("export const sandboxRows = [1];\n").failed).toBe(true);
    expect(lint("export const sandboxRow = 1;\n").failed).toBe(true);
    expect(
      lint("export const [sandbox] = [1];\nexport const pausedSandboxes = [1];\n").failed,
    ).toBe(false);
  });
});
