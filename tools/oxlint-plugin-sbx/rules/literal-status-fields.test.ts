import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/literal-status-fields": "error" });

const IMPORT = 'import * as Schema from "effect/Schema";\n';

describe("sbx/literal-status-fields", () => {
  it("reports a status decoded as a string and compared to a word", () => {
    const linted = lint(
      `${IMPORT}const Job = Schema.Struct({ id: Schema.String, status: Schema.String });\nexport const isDone = (job: typeof Job.Type) => job.status === "done";\n`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("literal-status-fields");
  });

  it("reports one inside optional and NullOr, compared in a switch or an array's includes", () => {
    expect(
      lint(
        `${IMPORT}const Job = Schema.Struct({ phase: Schema.optionalKey(Schema.NullOr(Schema.String)) });\nexport const label = (job: typeof Job.Type) => {\n  switch (job.phase) {\n    case "pending":\n      return 1;\n    default:\n      return 2;\n  }\n};\n`,
      ).failed,
    ).toBe(true);
    expect(
      lint(
        `${IMPORT}const Db = Schema.Struct({ resume_state: Schema.optional(Schema.String) });\nexport const ended = (db: typeof Db.Type) => ["gone", "failed"].includes(db.resume_state ?? "");\n`,
      ).failed,
    ).toBe(true);
    expect(
      lint(
        `${IMPORT}const Db = Schema.Struct({ resume_state: Schema.optional(Schema.String) });\nexport const ended = (db: typeof Db.Type) => ["gone", "failed"].includes(db.resume_state);\n`,
      ).failed,
    ).toBe(true);
  });

  it("allows a status decoded as literals", () => {
    expect(
      lint(
        `${IMPORT}const Job = Schema.Struct({ status: Schema.Literals(["done", "waiting"]) });\nexport const isDone = (job: typeof Job.Type) => job.status === "done";\n`,
      ).failed,
    ).toBe(false);
  });

  it("allows a string status the file never compares to a word", () => {
    expect(
      lint(
        `${IMPORT}const Job = Schema.Struct({ status: Schema.String });\nexport const labelOf = (job: typeof Job.Type) => \`is \${job.status}\`;\n`,
      ).failed,
    ).toBe(false);
  });

  it("allows another field decoded as a string", () => {
    expect(
      lint(
        `${IMPORT}const Job = Schema.Struct({ name: Schema.String });\nexport const isWeb = (job: typeof Job.Type) => job.name === "web";\n`,
      ).failed,
    ).toBe(false);
  });
});
