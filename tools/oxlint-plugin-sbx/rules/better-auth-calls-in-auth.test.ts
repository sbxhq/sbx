import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/better-auth-calls-in-auth": "error" });

describe("sbx/better-auth-calls-in-auth", () => {
  it("reports importing BetterAuthCallFailed", () => {
    const linted = lint(
      'import { BetterAuthCallFailed } from "../auth/errors.ts";\n' +
        "export const failed = new BetterAuthCallFailed({ cause: null });\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Add an Effect for this call to the Auth service");
  });

  it("reports it under another local name", () => {
    expect(
      lint(
        'import { BetterAuthCallFailed as Failed } from "../auth/errors.ts";\n' +
          "export const failed = new Failed({ cause: null });\n",
      ).failed,
    ).toBe(true);
  });

  it("allows the auth feature's other errors", () => {
    expect(
      lint(
        'import { AuthPoolCloseFailed } from "../auth/errors.ts";\n' +
          "export const failed = new AuthPoolCloseFailed({ cause: null });\n",
      ).failed,
    ).toBe(false);
  });
});
