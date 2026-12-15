import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (filename: string) =>
  lintFixture("export const value = 1;\n", { "sbx/no-tests-outside-tooling": "error" }, filename);

describe("sbx/no-tests-outside-tooling", () => {
  it("reports a test file in a package", () => {
    const linted = lint("packages/contract/src/ids.test.ts");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-tests-outside-tooling");
  });

  it("reports a spec file in an app", () => {
    expect(lint("apps/web/src/page.spec.tsx").failed).toBe(true);
  });

  it("allows tests of our tooling and end-to-end checks", () => {
    expect(lint("tools/oxlint-plugin-sbx/rules/rule.test.ts").failed).toBe(false);
    expect(lint("e2e/sandbox-lifecycle.test.ts").failed).toBe(false);
  });

  it("ignores ordinary source files", () => {
    expect(lint("packages/contract/src/ids.ts").failed).toBe(false);
  });
});
