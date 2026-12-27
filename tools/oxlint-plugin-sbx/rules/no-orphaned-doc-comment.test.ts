import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-orphaned-doc-comment": "error" });

describe("sbx/no-orphaned-doc-comment", () => {
  it("reports a doc comment directly followed by another", () => {
    const linted = lint(
      "/** Reads the log, newest last. */\n" +
        "/** One line of the log. */\n" +
        "export type LogLine = string;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-orphaned-doc-comment");
  });

  it("reports one separated only by blank lines", () => {
    expect(
      lint("/**\n * Reads the log.\n */\n\n/** One line. */\nexport type LogLine = string;\n")
        .failed,
    ).toBe(true);
  });

  it("allows doc comments on consecutive declarations", () => {
    expect(
      lint(
        "/** One line of the log. */\n" +
          "export type LogLine = string;\n" +
          "/** The log, newest last. */\n" +
          "export type Log = ReadonlyArray<LogLine>;\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a line or block comment before a doc comment", () => {
    expect(
      lint(
        "// The log's shape.\n" +
          "/* Kept as text. */\n" +
          "/** One line of the log. */\n" +
          "export type LogLine = string;\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a doc comment followed by a line comment", () => {
    expect(
      lint(
        "/** One line of the log. */\n" +
          "// oxlint-disable-next-line no-debugger -- stepping through\n" +
          "export type LogLine = string;\n",
      ).failed,
    ).toBe(false);
  });
});
