import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/service-with-make": "error" });

const imports =
  'import * as Context from "effect/Context";\nimport * as Effect from "effect/Effect";\nimport * as Layer from "effect/Layer";\n';

describe("sbx/service-with-make", () => {
  it("reports a service with a layer and no make", () => {
    const linted = lint(
      `${imports}export class Clock extends Context.Service<Clock, { readonly now: Effect.Effect<number> }>()("Clock") {\n  static readonly layer = Layer.succeed(Clock, { now: Effect.succeed(1) });\n}\n`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("make");
  });

  it("allows a service built from make", () => {
    expect(
      lint(
        `${imports}export class Clock extends Context.Service<Clock>()("Clock", {\n  make: Effect.succeed({ now: Effect.succeed(1) }),\n}) {\n  static readonly layer = Layer.effect(this, this.make);\n}\n`,
      ).failed,
    ).toBe(false);
  });

  it("allows a service only provided from outside", () => {
    expect(
      lint(
        `${imports}export class CurrentUser extends Context.Service<CurrentUser, { readonly id: string }>()("CurrentUser") {}\n`,
      ).failed,
    ).toBe(false);
  });
});
