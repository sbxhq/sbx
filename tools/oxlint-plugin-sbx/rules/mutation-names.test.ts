import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (name: string) =>
  lintFixture(
    `declare const useMutation: (options: object) => object;\nexport const ${name} = useMutation({});\n`,
    { "sbx/mutation-names": "error" },
  );

describe("sbx/mutation-names", () => {
  it("reports a bare verb", () => {
    const linted = lint("accept");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("acceptInvitation");
  });

  it("allows a verb and a noun", () => {
    expect(lint("acceptInvitation").failed).toBe(false);
  });
});
