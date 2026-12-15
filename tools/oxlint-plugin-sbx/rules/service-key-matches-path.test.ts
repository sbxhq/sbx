import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const manifest = { "apps/server/package.json": JSON.stringify({ name: "@sbx/server" }) };

const service = (key: string, className = "Auth") =>
  `import * as Context from "effect/Context";\nexport class ${className} extends Context.Service<${className}, {}>()(${JSON.stringify(key)}) {}\n`;

const lint = (source: string, filename = "apps/server/src/auth/Auth.ts") =>
  lintFixture(source, { "sbx/service-key-matches-path": "error" }, filename, manifest);

describe("sbx/service-key-matches-path", () => {
  it("allows the key built from package, folder and class", () => {
    expect(lint(service("@sbx/server/auth/Auth")).failed).toBe(false);
  });

  it("allows a service at the top of src", () => {
    expect(lint(service("@sbx/server/Config", "Config"), "apps/server/src/Config.ts").failed).toBe(
      false,
    );
  });

  it("reports a key with the wrong prefix and names the right one", () => {
    const linted = lint(service("sbx/server/auth/Auth"));
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("@sbx/server/auth/Auth");
  });

  it("reports a key that doesn't match the folder", () => {
    expect(lint(service("@sbx/server/Auth")).failed).toBe(true);
  });

  it("ignores classes that are not Context services", () => {
    expect(lint("export class Auth extends Error {}\n").failed).toBe(false);
  });
});
