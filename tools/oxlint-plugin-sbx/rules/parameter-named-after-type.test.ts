import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/parameter-named-after-type": "error" });

describe("sbx/parameter-named-after-type", () => {
  it("reports a parameter not named after its type", () => {
    const linted = lint(
      "type SecretPath = string;\nexport const read = (path: SecretPath) => path;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("secretPath: SecretPath");
  });

  it("allows the type's name, lowercased first", () => {
    expect(
      lint(
        "type SecretPath = string;\nexport const read = (secretPath: SecretPath) => secretPath;\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a qualifier in front of the type's name", () => {
    expect(
      lint(
        "type SecretPath = string;\nexport function read(recordedSecretPath: SecretPath) { return recordedSecretPath; }\n",
      ).failed,
    ).toBe(false);
  });

  it("leaves qualified, generic and one-letter types alone", () => {
    const source = [
      "declare namespace DateTime { type Utc = number }",
      "export const at = (from: DateTime.Utc) => from;",
      "export const all = (items: Array<string>) => items;",
      "export const same = <S,>(value: S) => value;",
      "",
    ].join("\n");
    expect(lint(source).failed).toBe(false);
  });

  it("checks a parameter that has a default value", () => {
    const linted = lint(
      'type SecretPath = string;\nexport const read = (path: SecretPath = "/") => path;\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("secretPath: SecretPath");
  });

  it("leaves built-in types alone", () => {
    expect(lint("export const since = (from: Date) => from;\n").failed).toBe(false);
  });
});
