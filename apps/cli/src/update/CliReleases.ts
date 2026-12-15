import { CLI_RELEASES_REPOSITORY } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";

import { ReleaseUnavailable } from "../errors.ts";
import { runProgram } from "../runProgram.ts";

const ReleaseList = Schema.fromJsonString(Schema.Array(Schema.Struct({ tagName: Schema.String })));

const ReleaseAssets = Schema.fromJsonString(
  Schema.Struct({
    tagName: Schema.String,
    assets: Schema.Array(Schema.Struct({ name: Schema.String, digest: Schema.String })),
  }),
);

const unreadable = () =>
  new ReleaseUnavailable({
    reason: `gh answered in a way sbx doesn't understand; is gh up to date?`,
  });

/** `digest` is `sha256:<hex>`, as GitHub lists it. */
export interface CliRelease {
  readonly tag: string;
  readonly assetName: string;
  readonly digest: string;
}

/**
 * The CLI's releases on GitHub, read and downloaded with the GitHub CLI: the repository is
 * private, and `gh` is how a person already installs sbx with their own access to it.
 */
export class CliReleases extends Context.Service<CliReleases>()("@sbx/cli/update/CliReleases", {
  make: Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const gh = Effect.fnUntraced(function* (ghArguments: ReadonlyArray<string>) {
      const { stdout, stderr, exitCode } = yield* runProgram("gh", [
        ...ghArguments,
        "--repo",
        CLI_RELEASES_REPOSITORY,
      ]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.catchTag("PlatformError", () =>
          Effect.fail(
            new ReleaseUnavailable({
              reason: `sbx update downloads the release with the GitHub CLI, gh, which isn't on the PATH. Install it (https://cli.github.com), sign it in with access to ${CLI_RELEASES_REPOSITORY} (gh auth login), and run sbx update again.`,
            }),
          ),
        ),
      );
      if (exitCode !== 0) {
        return yield* new ReleaseUnavailable({
          reason: `gh ${ghArguments.slice(0, 2).join(" ")} failed: ${stderr.trim()}\ngh has to be signed in with access to ${CLI_RELEASES_REPOSITORY}; gh auth status shows who it is.`,
        });
      }
      return stdout;
    });

    const latest = Effect.fn("CliReleases.latest")(function* (assetName: string) {
      const releases = yield* gh([
        "release",
        "list",
        "--exclude-drafts",
        "--exclude-pre-releases",
        "--limit",
        "100",
        "--json",
        "tagName",
      ]).pipe(
        Effect.flatMap((json) =>
          Schema.decodeEffect(ReleaseList)(json).pipe(Effect.mapError(unreadable)),
        ),
      );
      // Newest first; the repository releases more than the CLI.
      const latestRelease = releases.find((release) => release.tagName.startsWith("cli-v"));
      if (latestRelease === undefined) {
        return yield* new ReleaseUnavailable({
          reason: `${CLI_RELEASES_REPOSITORY} has no release of the CLI yet.`,
        });
      }
      const { tagName, assets } = yield* gh([
        "release",
        "view",
        latestRelease.tagName,
        "--json",
        "tagName,assets",
      ]).pipe(
        Effect.flatMap((json) =>
          Schema.decodeEffect(ReleaseAssets)(json).pipe(Effect.mapError(unreadable)),
        ),
      );
      const asset = assets.find((releaseAsset) => releaseAsset.name === assetName);
      if (asset === undefined) {
        return yield* new ReleaseUnavailable({
          reason: `${tagName} has no ${assetName}: sbx isn't released for this platform.`,
        });
      }
      const cliRelease: CliRelease = { tag: tagName, assetName, digest: asset.digest };
      return cliRelease;
    });

    const download = Effect.fn("CliReleases.download")(function* (
      cliRelease: CliRelease,
      outputPath: string,
    ) {
      yield* gh([
        "release",
        "download",
        cliRelease.tag,
        "--pattern",
        cliRelease.assetName,
        "--output",
        outputPath,
        "--clobber",
      ]);
    });

    return { latest, download };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
