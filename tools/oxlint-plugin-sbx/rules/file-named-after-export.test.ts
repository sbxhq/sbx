import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, filename: string) =>
  lintFixture(source, { "sbx/file-named-after-export": "error" }, filename);

describe("sbx/file-named-after-export", () => {
  it("reports a PascalCase file without an export of its name", () => {
    const linted = lint("export const transition = 1;\n", "SandboxMachine.ts");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("SandboxMachine.ts exports nothing named SandboxMachine");
  });

  it("allows a PascalCase file that exports its name", () => {
    expect(lint("export class Mailer {}\nexport const other = 1;\n", "Mailer.ts").failed).toBe(
      false,
    );
    expect(lint("const Api = 1;\nexport { Api };\n", "Api.ts").failed).toBe(false);
  });

  it("leaves lowercase files and components alone", () => {
    expect(lint("export const sandboxes = 1;\n", "schema.ts").failed).toBe(false);
    expect(lint("export const Card = () => null;\n", "PeopleCard.tsx").failed).toBe(false);
  });
});
