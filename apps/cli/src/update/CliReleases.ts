import { CLI_RELEASES_REPOSITORY } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ReleaseUnavailable } from "../errors.ts";

const ReleaseList = Schema.Array(
  Schema.Struct({ tag_name: Schema.String, prerelease: Schema.Boolean }),
);

const ReleaseAssets = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      digest: Schema.NullOr(Schema.String),
      browser_download_url: Schema.String,
    }),
  ),
});

const unavailable = (what: string) => (cause: { readonly message: string }) =>
  new ReleaseUnavailable({ reason: `Couldn't ${what} from GitHub: ${cause.message}` });

/** `digest` is `sha256:<hex>`, as GitHub lists it. */
export type CliRelease = {
  readonly tag: string;
  readonly assetName: string;
  readonly digest: string;
  readonly downloadUrl: string;
};

/**
 * The CLI's releases on GitHub, read from its public API without a token, so updating needs
 * nothing that `install.sh` didn't.
 */
export class CliReleases extends Context.Service<CliReleases>()("@sbx/cli/update/CliReleases", {
  make: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const github = httpClient.pipe(
      HttpClient.mapRequest(HttpClientRequest.prependUrl("https://api.github.com")),
      HttpClient.mapRequest(HttpClientRequest.setHeader("accept", "application/vnd.github+json")),
    );

    const latest = Effect.fn("CliReleases.latest")(function* (assetName: string) {
      const releases = yield* github
        .get(`/repos/${CLI_RELEASES_REPOSITORY}/releases`, { urlParams: { per_page: 100 } })
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ReleaseList)),
          Effect.mapError(unavailable(`read ${CLI_RELEASES_REPOSITORY}'s releases`)),
        );
      // Newest first; the repository releases more than the CLI.
      const latestRelease = releases.find(
        (release) => release.tag_name.startsWith("cli-v") && !release.prerelease,
      );
      if (latestRelease === undefined) {
        return yield* new ReleaseUnavailable({
          reason: `${CLI_RELEASES_REPOSITORY} has no release of the CLI yet.`,
        });
      }
      const { tag_name: tag, assets } = yield* github
        .get(`/repos/${CLI_RELEASES_REPOSITORY}/releases/tags/${latestRelease.tag_name}`)
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ReleaseAssets)),
          Effect.mapError(unavailable(`read release ${latestRelease.tag_name}`)),
        );
      const asset = assets.find((releaseAsset) => releaseAsset.name === assetName);
      if (asset === undefined || asset.digest === null) {
        return yield* new ReleaseUnavailable({
          reason: `${tag} has no ${assetName}: sbx isn't released for this platform.`,
        });
      }
      const cliRelease: CliRelease = {
        tag,
        assetName,
        digest: asset.digest,
        downloadUrl: asset.browser_download_url,
      };
      return cliRelease;
    });

    const download = Effect.fn("CliReleases.download")(function* (
      cliRelease: CliRelease,
      outputPath: string,
    ) {
      yield* httpClient.get(cliRelease.downloadUrl).pipe(
        Effect.flatMap((response) => Stream.run(response.stream, fileSystem.sink(outputPath))),
        Effect.mapError(unavailable(`download ${cliRelease.assetName}`)),
      );
    });

    return { latest, download };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
