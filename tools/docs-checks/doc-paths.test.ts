import * as Fs from "node:fs";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { ignorePatterns, missingPaths, pathIn, repositoryPaths } from "./doc-paths.ts";

/**
 * A path the guidance names is one an agent opens. `apps/server/src/database/relations.ts`
 * was in AGENTS.md and docs/design.md from 3394af04 on and never existed, and the web
 * rebuild (02ccdd26) left `repositories/variables-card.tsx` in design.md.
 */
const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

const root = path("");
const paths = repositoryPaths(root);
const patterns = ignorePatterns(root, paths);

const ALLOWED = new Map([["people-card.tsx", "an example of a file named after its component"]]);

const DOCS = [
  "AGENTS.md",
  ...Fs.readdirSync(path("docs"))
    .filter((file) => file.endsWith(".md"))
    // The old sbx's own files, which this repository replaced.
    .filter((file) => file !== "inventory-of-old-sbx.md")
    .map((file) => `docs/${file}`),
  ...Fs.readdirSync(path("apps"))
    .filter((app) => Fs.existsSync(path(`apps/${app}/AGENTS.md`)))
    .map((app) => `apps/${app}/AGENTS.md`),
];

const missing = DOCS.flatMap((doc) =>
  missingPaths(doc, Fs.readFileSync(path(doc), "utf8"), paths, patterns),
);

describe("paths in the docs", () => {
  it("every path the guidance and docs name exists", () => {
    expect(missing.filter((line) => !ALLOWED.has(line.replace(/^.*: /u, "")))).toEqual([]);
  });

  it("every allowed path is still named and still missing", () => {
    const named = new Set(missing.map((line) => line.replace(/^.*: /u, "")));
    expect([...ALLOWED.keys()].filter((allowed) => !named.has(allowed))).toEqual([]);
  });

  it("reads paths, file names and folders, and skips the rest", () => {
    expect(pathIn("apps/web/src/")).toBe("apps/web/src");
    expect(pathIn("ssh/SshRoutes.ts")).toBe("ssh/SshRoutes.ts");
    expect(pathIn("Mailer.ts")).toBe("Mailer.ts");
    expect(pathIn("sandbox/operation/scripts/")).toBe("sandbox/operation/scripts");
    expect(pathIn("effect/http-api")).toBeUndefined();
    expect(pathIn("sbx/no-vague-names")).toBeUndefined();
    expect(pathIn("apps/web/src/routes/<feature>/")).toBeUndefined();
    expect(pathIn("@sbx/ui/components/button")).toBeUndefined();
    expect(pathIn("~/.ssh/config")).toBeUndefined();
    expect(pathIn("sbx.yaml")).toBeUndefined();
    expect(pathIn(".agents/setup")).toBeUndefined();
    expect(pathIn(".github/workflows/")).toBe(".github/workflows");
  });

  it("reports a missing path but not an ignored output", () => {
    const known = new Set(["apps", "apps/server", "apps/server/src", "apps/server/src/Mailer.ts"]);
    const ignored = [{ directory: "", pattern: /^\.env$/u, anchored: false }];
    expect(
      missingPaths(
        "AGENTS.md",
        "See `apps/server/src/` and `Mailer.ts`, `apps/server/.env`,\n`server/src/gone.ts` and `Gone.ts`.",
        known,
        ignored,
      ),
    ).toEqual(["AGENTS.md:2: server/src/gone.ts", "AGENTS.md:2: Gone.ts"]);
  });
});
