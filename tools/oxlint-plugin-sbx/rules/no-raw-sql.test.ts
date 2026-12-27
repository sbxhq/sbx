import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(`import { sql } from "drizzle-orm";\n${source}`, { "sbx/no-raw-sql": "error" });

describe("sbx/no-raw-sql", () => {
  it("reports a statement through Effect's SQL client", () => {
    const linted = lint(
      "export const lock = (client, queue) =>\n" +
        "  client`select pg_advisory_xact_lock(hashtextextended(${queue}, 0))`;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Write the query with Drizzle's builders");
  });

  it("reports a statement written with Drizzle's sql, in any case and after a line break", () => {
    const linted = lint(
      "export const probe = (db) => db.execute(sql`SELECT 1`);\n" +
        "export const claim = (db) => db.execute(sql`\n  with due as (select 1) update outbox set attempts = 1`);\n",
    );
    expect(linted.output.match(/Write the query with Drizzle's builders/gu)).toHaveLength(2);
  });

  it("allows sql fragments inside Drizzle queries and check constraints", () => {
    expect(
      lint(
        "export const lowered = (column) => sql`lower(${column})`;\n" +
          "export const now = sql`now()`;\n" +
          "export const excluded = sql`excluded.type`;\n" +
          "export const retention = sql`interval '7 days'`;\n" +
          "export const check = (column) => sql`${column} in ('a', 'b')`;\n" +
          "export const selected = sql`selected_at is not null`;\n",
      ).failed,
    ).toBe(false);
  });

  it("allows other tagged templates", () => {
    expect(
      lint("export const tag = (strings) => strings;\nexport const text = tag`hello`;\n").failed,
    ).toBe(false);
  });
});
