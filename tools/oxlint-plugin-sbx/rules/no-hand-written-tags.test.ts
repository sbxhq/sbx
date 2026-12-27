import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-hand-written-tags": "error" });

const STATUS =
  'type Status = { readonly _tag: "Ready" } | { readonly _tag: "Failed"; readonly message: string };\n';

describe("sbx/no-hand-written-tags", () => {
  it("reports a comparison with _tag", () => {
    const linted = lint(
      `${STATUS}export const isReady = (status: Status) => status._tag === "Ready";\n`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("no-hand-written-tags");
    expect(
      lint(`${STATUS}export const isFailed = (status?: Status) => "Failed" !== status?._tag;\n`)
        .failed,
    ).toBe(true);
  });

  it("reports a comparison with a constant's member", () => {
    expect(
      lint(
        `const Tags = { Ready: "Ready" } as const;\n${STATUS}export const isReady = (status: Status) => status._tag === Tags.Ready;\n`,
      ).failed,
    ).toBe(true);
  });

  it("reports a switch on _tag", () => {
    expect(
      lint(
        `${STATUS}export const describe = (status: Status) => {\n  switch (status._tag) {\n    case "Ready":\n      return "ready";\n    case "Failed":\n      return status.message;\n  }\n};\n`,
      ).failed,
    ).toBe(true);
  });

  it("reports an object literal with a _tag", () => {
    expect(lint(`${STATUS}export const ready: Status = { _tag: "Ready" };\n`).failed).toBe(true);
    expect(
      lint('export const failed = { "_tag": "Failed", message: "no" } as const;\n').failed,
    ).toBe(true);
  });

  it("allows the type's helpers and constructors", () => {
    expect(
      lint(
        'import * as Data from "effect/Data";\nexport type Status = Data.TaggedEnum<{ Ready: {}; Failed: { readonly message: string } }>;\nexport const Status = Data.taggedEnum<Status>();\nexport const ready = Status.Ready();\nexport const isReady = (status: Status) => Status.$is("Ready")(status);\n',
      ).failed,
    ).toBe(false);
  });

  it("allows reading _tag without comparing it", () => {
    expect(
      lint(
        `${STATUS}export const labelOf = (status: Status) => \`state: \${status._tag}\`;\nexport const LABELS = { Ready: "ready", Failed: "failed" };\nexport const label = (status: Status) => LABELS[status._tag] === "ready";\n`,
      ).failed,
    ).toBe(false);
  });

  it("allows a _tag in a type", () => {
    expect(lint(STATUS.replace("type", "export type")).failed).toBe(false);
  });
});
