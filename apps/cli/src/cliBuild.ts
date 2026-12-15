import * as Data from "effect/Data";

import packageJson from "../package.json" with { type: "json" };

// `bun build --define` replaces these: the release workflow sets both, the local build the commit.
declare const SBX_CLI_COMMIT: string;
declare const SBX_CLI_RELEASE: string;

/** `Unstamped`: compiled by hand, or before builds were stamped. */
export type CliBuild = Data.TaggedEnum<{
  Source: {};
  Local: { readonly commit: string };
  Release: { readonly tag: string; readonly commit: string };
  Unstamped: {};
}>;
export const CliBuild = Data.taggedEnum<CliBuild>();

/** A compiled binary runs its code from Bun's embedded file system. */
export const isCompiled = () => {
  const [, script] = process.argv;
  return script === undefined || script.includes("$bunfs") || script.includes("~BUN");
};

const buildOf = (): CliBuild => {
  if (!isCompiled()) return CliBuild.Source();
  if (typeof SBX_CLI_COMMIT !== "string") return CliBuild.Unstamped();
  if (typeof SBX_CLI_RELEASE !== "string") return CliBuild.Local({ commit: SBX_CLI_COMMIT });
  return CliBuild.Release({ tag: SBX_CLI_RELEASE, commit: SBX_CLI_COMMIT });
};

export const cliBuild = buildOf();

/** What `sbx --version` prints after `sbx v`: `0.1.0 (8655c78)`. */
export const cliVersion = CliBuild.$match(cliBuild, {
  Source: () => `${packageJson.version} (dev)`,
  Local: ({ commit }) => `${packageJson.version} (${commit.slice(0, 7)}, local build)`,
  Release: ({ tag, commit }) => `${tag.replace(/^cli-v/u, "")} (${commit.slice(0, 7)})`,
  Unstamped: () => packageJson.version,
});
