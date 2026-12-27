import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (body: string) =>
  lintFixture(
    `declare const fail: (failure: string) => Error;\n` +
      `declare const isKeyRefusal: (code: string) => boolean;\n` +
      `export const failureOf = (status: number, code: string) => {\n${body}\n};\n`,
    { "sbx/no-forbidden-as-unauthorized": "error" },
  );

describe("sbx/no-forbidden-as-unauthorized", () => {
  it("reports 401 or 403 mapped to unauthorized", () => {
    const linted = lint(
      `if (status === 401 || status === 403) {\n  return fail("unauthorized");\n}\nreturn fail("rejected");`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("A 403 refuses this call, not the key");
  });

  it("reports a 403 alone, either way round, without a block", () => {
    expect(lint(`if (403 === status) return fail("unauthorized");\nreturn fail("x");`).failed).toBe(
      true,
    );
  });

  it("reports a 403 in an includes list", () => {
    expect(
      lint(`if ([401, 403].includes(status)) return fail("unauthorized");\nreturn fail("x");`)
        .failed,
    ).toBe(true);
  });

  it("reports a 403 case falling through to unauthorized", () => {
    expect(
      lint(
        `switch (status) {\n  case 401:\n  case 403:\n    return fail("unauthorized");\n  default:\n    return fail("x");\n}`,
      ).failed,
    ).toBe(true);
  });

  it("reports an object failure nested in the branch", () => {
    expect(
      lint(
        `if (status === 401 || status === 403) {\n  return { failure: "unauthorized", retryable: false };\n}\nreturn fail("x");`,
      ).failed,
    ).toBe(true);
  });

  it("allows 401 alone, and 403 as rejected", () => {
    expect(
      lint(
        `if (status === 401) return fail("unauthorized");\nif (status === 403) return fail("rejected");\nreturn fail("x");`,
      ).failed,
    ).toBe(false);
  });

  it("allows a 403 narrowed by a named check of the answer", () => {
    expect(
      lint(
        `if (status === 401 || (status === 403 && isKeyRefusal(code))) return fail("unauthorized");\nreturn fail("x");`,
      ).failed,
    ).toBe(false);
  });

  it("allows unauthorized in the else branch of a 403 check", () => {
    expect(
      lint(
        `if (status === 403) {\n  return fail("rejected");\n} else {\n  return fail("unauthorized");\n}`,
      ).failed,
    ).toBe(false);
  });

  it("allows a 403 case that is not unauthorized", () => {
    expect(
      lint(
        `switch (status) {\n  case 401:\n    return fail("unauthorized");\n  case 403:\n    return fail("rejected");\n  default:\n    return fail("x");\n}`,
      ).failed,
    ).toBe(false);
  });
});
