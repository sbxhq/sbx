import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-unknown": "error" });

describe("sbx/no-unknown", () => {
  it("reports a parameter typed unknown", () => {
    const linted = lint("export const check = (settings: unknown) => settings;\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-unknown");
  });

  it("reports a type guard over unknown", () => {
    expect(
      lint('export const isTheme = (value: unknown): value is "dark" => value === "dark";\n')
        .failed,
    ).toBe(true);
  });

  it("reports a property typed unknown", () => {
    expect(lint("export type Body = { readonly invitationId?: unknown };\n").failed).toBe(true);
  });

  it("allows unknown as a type argument a library asks for", () => {
    expect(
      lint(
        'import type * as Schedule from "effect/Schedule";\nexport type AnyInput<E> = Schedule.Schedule<unknown, E>;\n',
      ).failed,
    ).toBe(false);
  });
});
