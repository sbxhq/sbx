import * as Fs from "node:fs";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  inexact,
  offVersion,
  outsideCatalog,
  readManifest,
  workspaceManifests,
} from "./catalog.ts";

/**
 * One version of each dependency, chosen in one place: the root catalog. A workspace that pins
 * its own (wrangler in apps/site, 07ab4f9c; ten in apps/docs, carets included, 1e8741a8) drifts
 * from the rest, and a family split across versions (distilled at rc.20 and rc.24, 3d4c6b8a)
 * ships two copies of its core and had to be re-joined by hand (0ccde59f, bbf61131).
 */
const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

const root = readManifest(path("package.json"));
const effectSubtreeManifest = path(".repos/effect/packages/effect/package.json");
const catalog = root.workspaces?.catalog ?? {};

const isDistilled = (name: string) => name.startsWith("@distilled.cloud/");
// @effect/tsgo is Effect's language service, released on its own numbering.
const isEffect = (name: string) =>
  name === "effect" || (name.startsWith("@effect/") && name !== "@effect/tsgo");

describe("dependency catalog", () => {
  it("every workspace takes its dependencies from the catalog or the workspace", () => {
    const manifests = workspaceManifests(path(""), root);
    expect(manifests).toContain("apps/web/package.json");
    expect(
      ["package.json", ...manifests].flatMap((file) =>
        outsideCatalog(file, readManifest(path(file))),
      ),
    ).toEqual([]);
  });

  it("the catalog and the overrides pin exact versions", () => {
    expect(inexact(catalog)).toEqual([]);
    expect(inexact(root.overrides ?? {})).toEqual([]);
  });

  it("every distilled package is at one version", () => {
    const version = catalog["@distilled.cloud/core"] ?? "";
    expect(version).not.toEqual("");
    expect(offVersion(catalog, isDistilled, version)).toEqual([]);
  });

  // sbxhq/sbx, the public copy of this repository, leaves the subtree out, so there is nothing to
  // compare with; here it is tracked and the check always runs.
  it.skipIf(!Fs.existsSync(effectSubtreeManifest))(
    "Effect and its packages are at the version of the .repos/effect subtree",
    () => {
      const version = readManifest(effectSubtreeManifest).version;
      expect(offVersion(catalog, isEffect, version ?? "")).toEqual([]);
      expect(offVersion(root.overrides ?? {}, isEffect, version ?? "")).toEqual([]);
    },
  );

  it("reports pinned workspace versions, ranges and a split family", () => {
    expect(
      outsideCatalog("apps/docs/package.json", {
        dependencies: { react: "catalog:", "@sbx/ui": "workspace:*", srvx: "^1.0.8" },
        devDependencies: { wrangler: "4.173.1" },
      }),
    ).toEqual(["apps/docs/package.json: srvx ^1.0.8", "apps/docs/package.json: wrangler 4.173.1"]);
    expect(
      inexact({
        exact: "1.0.0-rc.24",
        alias: "npm:@voidzero-dev/vite-plus-core@8.3.8000",
        caret: "^2.0.14",
        tag: "latest",
      }),
    ).toEqual(["caret ^2.0.14", "tag latest"]);
    expect(
      offVersion(
        { "@distilled.cloud/core": "1.0.0-rc.24", "@distilled.cloud/opensearch": "1.0.0-rc.20" },
        isDistilled,
        "1.0.0-rc.24",
      ),
    ).toEqual(["@distilled.cloud/opensearch 1.0.0-rc.20"]);
  });
});
