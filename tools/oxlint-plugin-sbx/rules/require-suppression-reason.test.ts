import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, {
    "sbx/require-suppression-reason": "error",
    "no-debugger": "error",
  });

describe("sbx/require-suppression-reason", () => {
  it("allows a suppression with a reason", () => {
    const linted = lint(
      "// oxlint-disable-next-line no-debugger -- stepping through the fixture\ndebugger;\n",
    );
    expect(linted.output).not.toContain("require-suppression-reason");
    expect(linted.failed).toBe(false);
  });

  it("reports a suppression without a reason", () => {
    const linted = lint("// oxlint-disable-next-line no-debugger\ndebugger;\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("require-suppression-reason");
  });

  it("reports a TypeScript directive without a reason", () => {
    const linted = lint("// @ts-expect-error\nconst value: number = 'text';\nexport { value };\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("require-suppression-reason");
  });

  it("allows a TypeScript directive with a reason", () => {
    const linted = lint(
      "// @ts-expect-error the fixture is wrong on purpose\nconst value: number = 'text';\nexport { value };\n",
    );
    expect(linted.failed).toBe(false);
  });
});
