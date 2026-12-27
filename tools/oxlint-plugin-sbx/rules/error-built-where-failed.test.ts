import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/error-built-where-failed": "error" });

describe("sbx/error-built-where-failed", () => {
  it("reports a contract error built at the top of a module", () => {
    const linted = lint(
      'import { RepositoryNotFound } from "@sbx/contract";\nconst repositoryNotFound = new RepositoryNotFound({ message: "There is no such repository." });\nexport const missing = () => repositoryNotFound;\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("where the code fails");
  });

  it("reports an error class of the module's own and one named …Error", () => {
    expect(
      lint(
        'import * as Schema from "effect/Schema";\nclass Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}\nexport const refused = new Refused();\n',
      ).failed,
    ).toBe(true);
    expect(lint('export const failure = new MailError({ message: "down" });\n').failed).toBe(true);
  });

  it("allows an error built inside a function and other classes at the top", () => {
    expect(
      lint(
        'import { RepositoryNotFound } from "@sbx/contract";\nconst NO_SUCH_REPOSITORY = "There is no such repository.";\nconst textEncoder = new TextEncoder();\nif (NO_SUCH_REPOSITORY === "") throw new Error("No message");\nexport const missing = () => new RepositoryNotFound({ message: NO_SUCH_REPOSITORY });\nexport const encoded = textEncoder.encode(NO_SUCH_REPOSITORY);\n',
      ).failed,
    ).toBe(false);
  });
});
