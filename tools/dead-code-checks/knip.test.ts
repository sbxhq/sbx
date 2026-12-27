import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { deadCodeIn, knipBin } from "./knip.ts";

/**
 * A refactor leaves files and exports behind. a1e50d86 (#236, "and no dead files") deleted
 * three files nothing imported and stopped exporting four names, and in the same week
 * baseImageLogQuery, shortDateFormat and PageTab were exported for no other file. knip reads
 * the import graph from each workspace's entry points (knip.jsonc names the ones it can't see).
 * An export only its own file uses loses `export`; one that exported Effects need in their
 * declarations says so with `@public`.
 */
const root = Url.fileURLToPath(new URL("../../", import.meta.url));

describe("dead code", () => {
  it(
    "every file is imported and every export is imported by another file",
    { timeout: 300_000 },
    () => {
      expect(deadCodeIn(knipBin(root), root)).toEqual([]);
    },
  );

  it("reports a file nothing imports and an export nobody imports", { timeout: 60_000 }, () => {
    const directory = Fs.mkdtempSync(Path.join(Os.tmpdir(), "dead-code-"));
    try {
      const write = (file: string, text: string) =>
        Fs.writeFileSync(Path.join(directory, file), text);
      write("package.json", '{ "name": "fixture", "type": "module", "main": "index.ts" }');
      write("index.ts", 'import { used } from "./used.ts";\nconsole.log(used);\n');
      write(
        "used.ts",
        "export const used = 1;\nexport const unused = 2;\nexport type Unused = 3;\n",
      );
      write("orphan.ts", "export const orphan = 4;\n");
      expect(
        deadCodeIn(knipBin(root), directory, ["--include", "files,exports,types"]).toSorted(),
      ).toEqual([
        "orphan.ts (unused file)",
        "used.ts: Unused (unused type)",
        "used.ts: unused (unused export)",
      ]);
    } finally {
      Fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
