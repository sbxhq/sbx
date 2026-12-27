import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const SCHEMAS = {
  "apps/server/src/repository/schema.ts": "export const repositories = {};\n",
  "apps/server/src/sandbox/schema.ts": "export const sandboxes = {};\n",
  "apps/server/src/database/schema.ts": 'export * from "../sandbox/schema.ts";\n',
};

const lint = (source: string, filename = "apps/server/src/repository/Repository.ts") =>
  lintFixture(source, { "sbx/feature-queries-own-tables": "error" }, filename, SCHEMAS);

describe("sbx/feature-queries-own-tables", () => {
  it("reports a select from another feature's table", () => {
    const linted = lint(
      'import { sandboxes } from "../sandbox/schema.ts";\n' +
        "export const list = (db) => db.select().from(sandboxes);\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("belongs to the sandbox feature");
  });

  it("reports an update, insert or delete through a namespace import", () => {
    for (const query of ["update", "insert", "delete"]) {
      const linted = lint(
        'import * as tables from "../../repository/schema.ts";\n' +
          `export const write = (db) => db.${query}(tables.repositories);\n`,
        "apps/server/src/sandbox/api/Sandbox.ts",
      );
      expect(linted.failed).toBe(true);
      expect(linted.output).toContain("belongs to the repository feature");
    }
  });

  it("reports a table imported from database/schema.ts", () => {
    const linted = lint(
      'import { sandboxes } from "../database/schema.ts";\n' +
        "export const list = (db) => db.select().from(sandboxes);\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("not from database/schema.ts");
  });

  it("allows joining another feature's table", () => {
    expect(
      lint(
        'import { repositories } from "./schema.ts";\n' +
          'import { sandboxes } from "../sandbox/schema.ts";\n' +
          "export const list = (db) =>\n" +
          "  db.select().from(repositories).innerJoin(sandboxes, true).leftJoin(sandboxes, true);\n",
      ).failed,
    ).toBe(false);
  });

  it("allows querying the feature's own tables", () => {
    expect(
      lint(
        'import * as tables from "../schema.ts";\n' +
          "export const write = (db) => db.update(tables.sandboxes).set({});\n",
        "apps/server/src/sandbox/worker/SandboxJobs.ts",
      ).failed,
    ).toBe(false);
  });

  it("ignores schema.ts and the database folder", () => {
    const query =
      'import { sandboxes } from "../sandbox/schema.ts";\n' +
      "export const list = (db) => db.select().from(sandboxes);\n";
    expect(lint(query, "apps/server/src/service/schema.ts").failed).toBe(false);
    expect(lint(query, "apps/server/src/database/Database.ts").failed).toBe(false);
  });
});
