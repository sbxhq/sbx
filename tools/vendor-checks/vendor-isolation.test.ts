import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { namingsOutsideHome, sourceFiles, type Vendor } from "./vendor-isolation.ts";

/**
 * Everything that differs between one outside service and the next lives in its own folder, so
 * shared code, routes, columns and the web app never name a vendor, and adding a provider
 * is a folder and a line in its registry. Checked by reading the sources, not trusted to review.
 */
const VENDORS: ReadonlyArray<Vendor> = [
  {
    label: "providers",
    // Sprites runs on Fly.io and its SDK is distilled's fly-io; "on the fly" stays a phrase.
    names:
      /\b(e2b|boat|daytona|modal|instabox|superserve|sprites|vercel|boxd|sailboxes|beam|fly[-.]?io)/iu,
    homes: [
      "apps/server/src/connection/provider/e2b/",
      "apps/server/src/connection/provider/boat/",
      "apps/server/src/connection/provider/daytona/",
      "apps/server/src/connection/provider/modal/",
      "apps/server/src/connection/provider/instabox/",
      "apps/server/src/connection/provider/superserve/",
      "apps/server/src/connection/provider/sprites/",
      "apps/server/src/connection/provider/vercel/",
      "apps/server/src/connection/provider/boxd/",
      "apps/server/src/connection/provider/sailboxes/",
      "apps/server/src/connection/provider/beam/",
    ],
    registries: [
      "apps/server/src/connection/provider/makeProviderClient.ts",
      "packages/contract/src/connection/fields.ts",
    ],
  },
  {
    label: "services",
    // Cloudflare (R2, D1) isn't listed: sbx itself runs on Cloudflare, so its name is everywhere.
    names:
      /\b(neon|planet ?scale|tinybird|supabase|upstash|open ?router|turso|open ?search|meili ?search|turbopuffer|doppler)/iu,
    homes: [
      "apps/server/src/service/client/neon/",
      "apps/server/src/service/client/planetscale/",
      "apps/server/src/service/client/tinybird/",
      "apps/server/src/service/client/supabase/",
      "apps/server/src/service/client/upstash/",
      "apps/server/src/service/client/openrouter/",
      "apps/server/src/service/client/turso/",
      "apps/server/src/service/client/opensearch/",
      "apps/server/src/service/client/meilisearch/",
      "apps/server/src/service/client/turbopuffer/",
      "apps/server/src/service/client/doppler/",
    ],
    registries: [
      "apps/server/src/service/client/makeServiceClient.ts",
      "packages/contract/src/service/fields.ts",
    ],
  },
  {
    label: "the secret store and the Infisical service",
    names: /infisical/iu,
    homes: ["apps/server/src/secret/", "apps/server/src/service/client/infisical/"],
    registries: [
      "apps/server/src/service/client/makeServiceClient.ts",
      "packages/contract/src/service/fields.ts",
    ],
  },
  { label: "mail", names: /resend/iu, homes: ["apps/server/src/email/"], registries: [] },
  {
    label: "coding agents",
    names: /(?<!&)\bamp(?![a-z])|ampcode|\borbs?\b/iu,
    homes: ["apps/server/src/agent/runner/amp/", "apps/controllers/src/controller/amp/"],
    registries: [
      "apps/server/src/agent/runner/agentRunnerOf.ts",
      "apps/controllers/src/controller/controllerOf.ts",
      "packages/contract/src/agent/fields.ts",
    ],
  },
  {
    // Claude Code itself is named elsewhere too, as an editor and a local agent; these are only
    // its self-hosted environments'.
    label: "Claude's self-hosted environments",
    names: /anthropic|self-hosted-runner|claude_runner|environment key|claude\.ai/iu,
    homes: ["apps/server/src/agent/runner/claude/", "apps/controllers/src/controller/claude/"],
    registries: [
      "apps/server/src/agent/runner/agentRunnerOf.ts",
      "apps/controllers/src/controller/controllerOf.ts",
      "packages/contract/src/agent/fields.ts",
    ],
  },
  {
    label: "Cursor's self-hosted pools",
    names: /cursor-agent|cursor\.com|\bcursor_[a-z]/iu,
    homes: ["apps/server/src/agent/runner/cursor/", "apps/controllers/src/controller/cursor/"],
    registries: [
      "apps/server/src/agent/runner/agentRunnerOf.ts",
      "apps/controllers/src/controller/controllerOf.ts",
      "packages/contract/src/agent/fields.ts",
    ],
  },
  {
    label: "Devin's outposts",
    names: /\bdevin|outposts?\b/iu,
    homes: ["apps/server/src/agent/runner/devin/", "apps/controllers/src/controller/devin/"],
    registries: [
      "apps/server/src/agent/runner/agentRunnerOf.ts",
      "apps/controllers/src/controller/controllerOf.ts",
      "packages/contract/src/agent/fields.ts",
    ],
  },
  {
    label: "the payment provider",
    names: /polar\b/iu,
    homes: ["apps/server/src/billing/"],
    registries: [],
  },
];

const ROOT = Url.fileURLToPath(new URL("../../", import.meta.url));
const GUARDED = [
  "apps/cli/src",
  "apps/controllers/src",
  "apps/server/src",
  "apps/web/src",
  "packages/contract/src",
];
const files = GUARDED.flatMap((directory) => sourceFiles(ROOT, directory));
const read = (file: string) => Fs.readFileSync(Path.join(ROOT, file), "utf8");

describe("vendors stay in their folders", () => {
  for (const vendor of VENDORS) {
    it(`names ${vendor.label} only in their folders and registries`, () => {
      expect(namingsOutsideHome(vendor, files, read)).toEqual([]);
    });
  }

  it("reports a naming outside the vendor's home", () => {
    const vendor: Vendor = { label: "x", names: /acme/iu, homes: ["home/"], registries: [] };
    const contents: Record<string, string> = { "home/a.ts": "acme", "shared/b.ts": "ok\nAcme" };
    expect(
      namingsOutsideHome(vendor, Object.keys(contents), (file) => contents[file] ?? ""),
    ).toEqual(["shared/b.ts:2"]);
  });
});
