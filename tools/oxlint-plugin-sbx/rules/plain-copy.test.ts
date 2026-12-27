import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, options: object = {}, filename = "src/fixture.tsx") =>
  lintFixture(source, { "sbx/plain-copy": ["error", options] }, filename);

describe("sbx/plain-copy", () => {
  it("reports two sentences joined by a semicolon", () => {
    const linted = lint('export const note = "The key is gone; replace it under Settings.";\n');
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("period");
  });

  it("reports a semicolon after an interpolation", () => {
    expect(lint("declare const a: string;\nexport const note = `${a}; try again.`;\n").failed).toBe(
      true,
    );
  });

  it("reports a semicolon in JSX text", () => {
    expect(lint("export const Note = () => <p>Building it; wait a minute.</p>;\n").failed).toBe(
      true,
    );
  });

  it('reports "Could not"', () => {
    const linted = lint(
      "declare const a: string;\nexport const note = `Could not sign out: ${a}`;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Couldn't");
  });

  it("allows plain sentences, code and keys", () => {
    expect(lint('export const note = "Couldn\'t copy. Select it and copy it.";\n').failed).toBe(
      false,
    );
    expect(lint('import { a } from "a; b";\nexport const keys = { "a; b": a };\n').failed).toBe(
      false,
    );
    expect(lint('export const css = "color:red;";\n').failed).toBe(false);
  });

  it("checks only messages and reasons with messagesOnly", () => {
    const options = { messagesOnly: true };
    expect(lint('export const note = "Gone; add it again.";\n', options).failed).toBe(false);
    expect(
      lint('export const refusal = { message: "Gone; add it again." };\n', options).failed,
    ).toBe(true);
  });

  it("allows pending copy, in its own file only", () => {
    const options = { pending: [{ file: "src/fixture.tsx", text: "Gone; add" }] };
    expect(lint('export const note = "Gone; add it again.";\n', options).failed).toBe(false);
    expect(
      lint('export const note = "Gone; add it again.";\n', options, "src/other.tsx").failed,
    ).toBe(true);
  });
});
