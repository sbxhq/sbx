import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, filename = "src/routes/people.tsx") =>
  lintFixture(source, { "sbx/thin-route-files": "error" }, filename);

const route = 'export const Route = createFileRoute("/people")({ component: PeoplePage });\n';

describe("sbx/thin-route-files", () => {
  it("allows the Route and one page component", () => {
    expect(lint(`${route}function PeoplePage() {\n  return null;\n}\n`).failed).toBe(false);
  });

  it("allows an arrow-function page component", () => {
    expect(lint(`const PeoplePage = () => null;\n${route}`).failed).toBe(false);
  });

  it("reports a second component", () => {
    const linted = lint(
      `${route}function PeoplePage() {\n  return null;\n}\nfunction MemberRow() {\n  return null;\n}\n`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("one page component");
  });

  it("reports other top-level values", () => {
    expect(
      lint(`${route}const InviteValues = { email: "" };\nexport { InviteValues };\n`).failed,
    ).toBe(true);
  });

  it("ignores files outside routes", () => {
    expect(
      lint(
        "function A() {\n  return null;\n}\nexport function B() {\n  return A();\n}\n",
        "src/people/a.tsx",
      ).failed,
    ).toBe(false);
  });
});
