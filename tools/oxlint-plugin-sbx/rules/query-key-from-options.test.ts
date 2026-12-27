import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/query-key-from-options": "error" }, "src/sandboxes/use-sandbox.ts");

describe("sbx/query-key-from-options", () => {
  it("allows a key written in queryOptions and infiniteQueryOptions", () => {
    expect(
      lint(
        'export const sandboxesQuery = queryOptions({ queryKey: ["sandboxes"], queryFn: list });\n' +
          "export const sandboxQuery = (id: string) =>\n" +
          '  infiniteQueryOptions({ queryKey: ["sandboxes", id], queryFn: get });\n',
      ).failed,
    ).toBe(false);
  });

  it("allows the query's own key, a prefix of it, and a key built from it", () => {
    expect(
      lint(
        "void queryClient.invalidateQueries({ queryKey: sandboxQuery(id).queryKey });\n" +
          "void queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey, exact: true });\n" +
          "queryClient.setQueryData(sandboxQuery(id).queryKey, sandbox);\n" +
          'void queryClient.invalidateQueries({ queryKey: [...templateQuery(id).queryKey, "log"] });\n',
      ).failed,
    ).toBe(false);
  });

  it("reports a literal key passed to invalidateQueries", () => {
    const linted = lint('void queryClient.invalidateQueries({ queryKey: ["repositories"] });\n');
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("query-key-from-options");
  });

  it("reports literal keys in removeQueries, cancelQueries and ensureQueryData", () => {
    const linted = lint(
      'queryClient.removeQueries({ queryKey: ["session"] });\n' +
        'void queryClient.cancelQueries({ queryKey: ["repositories", id, "recipe"], exact: true });\n' +
        'void queryClient.ensureQueryData({ queryKey: ["session"], queryFn: getSession });\n',
    );
    expect(linted.output.match(/query-key-from-options/gu)?.length).toBe(3);
  });

  it("reports a literal key in an inline useQuery", () => {
    expect(lint('useQuery({ queryKey: ["device", code], queryFn: read });\n').failed).toBe(true);
  });

  it("reports a literal key as setQueryData's and getQueryData's first argument", () => {
    const linted = lint(
      'queryClient.setQueryData(["sandboxes", id], sandbox);\n' +
        'queryClient.getQueryData(["sandboxes"]);\n',
    );
    expect(linted.output.match(/query-key-from-options/gu)?.length).toBe(2);
  });
});
