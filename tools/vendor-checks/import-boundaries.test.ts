import * as Fs from "node:fs";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  dependenciesWithoutOneHome,
  importBoundariesOf,
  misplacedBoundaries,
  type ImportBoundary,
} from "./import-boundaries.ts";

/**
 * Each vendor SDK may be imported only in its home, through `eslint/no-restricted-imports`. oxlint
 * replaces that rule in each override instead of merging it, and the lists written out by hand
 * drifted: @distilled.cloud/fly-io, vercel and boxd were left out of most of them, Polar was listed
 * twice and the Meilisearch client's list missed OpenSearch (32213f2e, c4dbf744, 3d4c6b8a). So
 * vite.config.ts computes every list from one table, and this checks the table and the lists.
 */
const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

/** The server's dependencies that aren't a vendor's SDK, with why. */
const NOT_VENDOR_SDKS = new Map([
  ["@effect/sql-pg", "Effect's Postgres client, used through the Database service"],
  ["@sbx/contract", "sbx's own"],
  ["@sbx/email", "sbx's own"],
  ["drizzle-orm", "the query builder; only Handlers are kept from it, by their own rule"],
  ["effect", "everywhere"],
  ["pg", "Better Auth's pool, opened by InvocationDatabase"],
]);

const configModule: unknown = await import(Url.pathToFileURL(path("vite.config.ts")).href);
const { boundaries, lists } = importBoundariesOf(configModule);
const serverPackage: { readonly dependencies: Record<string, string> } = JSON.parse(
  Fs.readFileSync(path("apps/server/package.json"), "utf8"),
);
const dependencies = Object.keys(serverPackage.dependencies);

describe("import boundaries", () => {
  it("gives every vendor SDK the server depends on exactly one entry", () => {
    expect(dependencies).toContain("@distilled.cloud/core");
    expect(
      dependenciesWithoutOneHome(
        dependencies.filter((dependency) => !NOT_VENDOR_SDKS.has(dependency)),
        boundaries,
      ),
    ).toEqual([]);
  });

  it("names homes that exist", () => {
    expect(
      boundaries.flatMap(({ homes }) => homes).filter((home) => !Fs.existsSync(path(home))),
    ).toEqual([]);
  });

  it("restricts every boundary once in each list, except in its homes", () => {
    expect(lists.length).toBeGreaterThan(30);
    expect(misplacedBoundaries(lists, boundaries)).toEqual([]);
  });

  it("reports a missing, a repeated and a home's boundary", () => {
    const acme: ImportBoundary = { group: ["acme", "acme/*"], message: "Use Acme.", homes: ["a"] };
    const pattern = { group: acme.group, message: acme.message };
    expect(
      misplacedBoundaries(
        [
          { files: ["b/**"], patterns: [] },
          { files: ["c/**"], patterns: [pattern, pattern] },
          { files: ["a/**"], patterns: [pattern] },
          { files: ["d/**"], patterns: [pattern] },
        ],
        [acme],
      ),
    ).toEqual([
      "b/**: acme listed 0 times, not once",
      "c/**: acme listed 2 times, not once",
      "a/**: acme listed 1 times in its home",
    ]);
    expect(dependenciesWithoutOneHome(["acme", "acme-two", "@x/y"], [acme])).toEqual([
      "acme-two: 0 boundaries",
      "@x/y: 0 boundaries",
    ]);
  });
});
