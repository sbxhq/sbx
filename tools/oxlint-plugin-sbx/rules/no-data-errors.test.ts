import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/no-data-errors": "error" });

describe("sbx/no-data-errors", () => {
  it("reports Data.TaggedError", () => {
    const linted = lint(
      'import * as Data from "effect/Data";\nexport class Gone extends Data.TaggedError("Gone")<{}> {}\n',
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Schema.TaggedError");
  });

  it("allows Schema.TaggedError", () => {
    expect(
      lint(
        'import * as Schema from "effect/Schema";\nexport class Gone extends Schema.TaggedError<Gone>()("Gone", {}) {}\n',
      ).failed,
    ).toBe(false);
  });
});
