import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (body: string) =>
  lintFixture(`import * as Effect from "effect/Effect";\n${body}`, {
    "sbx/effect-fn-over-gen": "error",
  });

describe("sbx/effect-fn-over-gen", () => {
  it("reports an arrow function that returns Effect.gen", () => {
    const linted = lint(
      "export const load = (id: string) => Effect.gen(function* () { return id; });\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("use Effect.fn");
  });

  it("reports a function whose only statement returns Effect.gen", () => {
    expect(
      lint(
        "export function load(id: string) {\n  return Effect.gen(function* () { return id; });\n}\n",
      ).failed,
    ).toBe(true);
  });

  it("reports a function that returns Effect.gen piped into combinators", () => {
    const linted = lint(
      'export const load = (id: string) =>\n  Effect.gen(function* () { return id; }).pipe(Effect.orDie, Effect.withSpan("load"));\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("extra arguments");
    expect(
      lint(
        "export function load(id: string) {\n  return Effect.gen(function* () { return id; }).pipe(Effect.orDie).pipe(Effect.asVoid);\n}\n",
      ).failed,
    ).toBe(true);
  });

  it("allows a piped Effect.gen value and a function that pipes something else", () => {
    expect(
      lint(
        "export const value = Effect.gen(function* () { return 1; }).pipe(Effect.orDie);\nexport const load = (id: string) => Effect.succeed(id).pipe(Effect.orDie);\n",
      ).failed,
    ).toBe(false);
  });

  it("allows Effect.fn and an Effect.gen value", () => {
    expect(
      lint(
        'export const load = Effect.fn("load")(function* (id: string) { return id; });\nexport const value = Effect.gen(function* () { return 1; });\n',
      ).failed,
    ).toBe(false);
  });
});
