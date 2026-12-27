import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/worker-safe-imports": "error" });

describe("sbx/worker-safe-imports", () => {
  it("reports Node-only built-ins, with or without node:", () => {
    const sources = ["node:net", "node:fs", "fs/promises", "node:child_process", "os"];
    const linted = lint(
      sources.map((source, index) => `import * as Module${index} from "${source}";\n`).join(""),
    );
    expect(linted.failed).toBe(true);
    for (const source of sources) expect(linted.output).toContain(`"${source}" doesn't run`);
    expect(linted.output).toContain("workerd has no sockets");
  });

  it("reports packages that need Node or Bun, and their subpaths", () => {
    const sources = ["hono", "ssh2", "@effect/platform-node/NodeRuntime", "@effect/platform-bun"];
    const linted = lint(
      sources.map((source, index) => `import * as Module${index} from "${source}";\n`).join(""),
    );
    expect(linted.failed).toBe(true);
    for (const source of sources) expect(linted.output).toContain(`"${source}" doesn't run`);
    expect(linted.output).toContain("needs Node or Bun");
  });

  it("reports Bun's own modules, re-exports and dynamic imports", () => {
    expect(lint('import { $ } from "bun";\nexport const shell = $;\n').failed).toBe(true);
    expect(lint('export { createServer } from "node:http";\n').failed).toBe(true);
    expect(lint('export const http = await import("node:https");\n').failed).toBe(true);
  });

  it("allows what workerd's Node compatibility offers, and look-alike packages", () => {
    expect(
      lint(
        'import * as Crypto from "node:crypto";\n' +
          'import * as Path from "node:path";\n' +
          'import * as Url from "node:url";\n' +
          'import * as Http from "effect/unstable/http/HttpClient";\n' +
          'import { honoLike } from "honorific";\n' +
          "export const used = [Crypto, Path, Url, Http, honoLike];\n",
      ).failed,
    ).toBe(false);
  });
});
