import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/type-from-schema": "error" });

const schema =
  "import * as Schema from 'effect/Schema';\n" +
  "export const Running = Schema.Struct({ revision: Schema.Int });\n";

describe("sbx/type-from-schema", () => {
  it("allows the type derived from the Schema", () => {
    expect(lint(`${schema}export type Running = typeof Running.Type;\n`).failed).toBe(false);
    expect(lint(`${schema}export type Running = typeof Running.Encoded;\n`).failed).toBe(false);
  });

  it("reports an interface written next to a Schema of the same name", () => {
    const linted = lint(`${schema}export interface Running { readonly revision: number }\n`);
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("type Running = typeof Running.Type");
  });

  it("reports an object type written next to a Schema of the same name", () => {
    expect(lint(`${schema}export type Running = { readonly revision: number };\n`).failed).toBe(
      true,
    );
  });

  it("sees a Schema built with pipe", () => {
    const piped =
      "import * as Schema from 'effect/Schema';\n" +
      "export const Name = Schema.String.pipe(Schema.brand('Name'));\n" +
      "export type Name = string;\n";
    expect(lint(piped).failed).toBe(true);
  });

  it("leaves types without a Schema alone", () => {
    expect(lint("export interface Transition { readonly changed: boolean }\n").failed).toBe(false);
  });
});
