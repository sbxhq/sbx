import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (endpoints: string) =>
  lintFixture(
    `import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";\n` +
      `export class AccountApi extends HttpApiGroup.make("account")\n${endpoints}  .prefix("/api/accounts") {}\n`,
    { "sbx/unique-endpoint-names": "error" },
  );

describe("sbx/unique-endpoint-names", () => {
  it("reports a repeated endpoint name", () => {
    const linted = lint(
      `  .add(HttpApiEndpoint.get("me", "/me"))\n  .add(HttpApiEndpoint.post("me", "/me2"))\n`,
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain('already has an endpoint named "me"');
  });

  it("reports a repeated name inside one add", () => {
    expect(
      lint(`  .add(HttpApiEndpoint.get("me", "/me"), HttpApiEndpoint.get("me", "/me2"))\n`).failed,
    ).toBe(true);
  });

  it("allows different names", () => {
    expect(
      lint(`  .add(HttpApiEndpoint.get("me", "/me"))\n  .add(HttpApiEndpoint.get("me2", "/me2"))\n`)
        .failed,
    ).toBe(false);
  });
});
