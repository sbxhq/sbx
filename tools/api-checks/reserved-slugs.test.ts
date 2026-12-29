import * as FileSystem from "node:fs";
import * as Url from "node:url";

import { Api, OrganizationSlug, ReservedSlug } from "@sbx/contract";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { apiSegmentsOf, publicNamesIn, routerSegmentsIn, webRouteSegmentsIn } from "./paths.ts";

const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

const isReservedSlug = Schema.is(ReservedSlug);
const isOrganizationSlug = Schema.is(OrganizationSlug);
/** Shaped like a slug, reserved or not: a path a slug could otherwise take. */
const SLUG_SHAPED = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * An organization's pages are at `/<slug>/…`, beside the web app's other pages, its public files
 * and the server's paths, so a slug must never be one of theirs (`ReservedSlug`).
 */
describe("organization slugs never take a path sbx uses", () => {
  it("reserves every top-level page of the web app", () => {
    const segments = webRouteSegmentsIn(path("apps/web/src/routes"));
    expect([...segments].filter((segment) => !isReservedSlug(segment))).toEqual([]);
    expect(segments.has("sign-in")).toBe(true);
  });

  // An old path (`/sandboxes/…`) is sent into the organization by its first part, which no slug
  // may then be.
  it("reserves every page of an organization", () => {
    const segments = webRouteSegmentsIn(path("apps/web/src/routes/_signed-in/$slug"));
    expect([...segments].filter((segment) => !isReservedSlug(segment))).toEqual([]);
    expect(segments.has("sandboxes")).toBe(true);
  });

  // `/settings/profile` matches no page under `$slug`, and the router runs `$slug`'s `beforeLoad`,
  // which sends it into the organization, only for a path some route matches.
  it("matches every deeper path, so an old one reaches the redirect", () => {
    expect(FileSystem.existsSync(path("apps/web/src/routes/_signed-in/$slug/$.tsx"))).toBe(true);
  });

  it("reserves every file and folder the web app serves at its root", () => {
    const names = [...publicNamesIn(path("apps/web/public"))].filter((name) =>
      SLUG_SHAPED.test(name),
    );
    expect(names.filter((name) => !isReservedSlug(name))).toEqual([]);
  });

  it("reserves every first segment of the server's paths", () => {
    const segments = [...apiSegmentsOf(Api), ...routerSegmentsIn(path("apps/server/src"))];
    expect(segments.filter((segment) => !isReservedSlug(segment))).toEqual([]);
    expect(segments).toContain("health");
  });

  it("refuses a reserved slug and takes a free one", () => {
    expect(isOrganizationSlug("settings")).toBe(false);
    expect(isOrganizationSlug("batuhan-4f2")).toBe(true);
  });
});
