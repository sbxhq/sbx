import { createHash } from "node:crypto";
import { platform } from "node:os";
import { delimiter } from "node:path";

import { CLI_RELEASES_REPOSITORY } from "@sbx/contract";
import { Command } from "effect/cli";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { CliBuild, cliBuild, cliVersion } from "../cliBuild.ts";
import { NotAReleaseBuild, UpdateFailed } from "../errors.ts";
import { runProgram } from "../runProgram.ts";
import { type CliRelease, CliReleases } from "./CliReleases.ts";

const isWindows = platform() === "win32";

const operatingSystemName = () => {
  if (isWindows) return "windows";
  return platform();
};

const executableExtension = () => {
  if (isWindows) return ".exe";
  return "";
};

/** The release's file for this machine, as `.github/workflows/release-cli.yml` names it. */
const assetName = `sbx-${operatingSystemName()}-${process.arch}${executableExtension()}`;

const installCommandOf = (cliRelease: CliRelease, outputPath: string) =>
  `curl -fsSL -o ${outputPath} ${cliRelease.downloadUrl}`;

const digestOf = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The path the person ran sbx by, which may be a link to the binary. */
const invokedPath = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const invokedName = process.argv0;
  if (invokedName.includes("/") || invokedName.includes("\\")) return path.resolve(invokedName);
  const searchPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
  for (const directory of searchPath.split(delimiter)) {
    if (directory === "") continue;
    const candidate = path.join(directory, `${invokedName}${executableExtension()}`);
    if (yield* fileSystem.exists(candidate)) return candidate;
  }
  return process.execPath;
});

/** The running binary, once it is a release (or an unstamped build) that no link points to. */
const replaceableBinary = Effect.fnUntraced(function* (cliRelease: CliRelease) {
  const fileSystem = yield* FileSystem.FileSystem;
  const linkPath = yield* invokedPath;
  const linkInfo = yield* fileSystem.lstat(linkPath);
  if (linkInfo.type === "SymbolicLink") {
    return yield* new NotAReleaseBuild({
      reason: `${linkPath} is a link to ${process.execPath}. Update that where it came from, or put the release in the link's place:\n  rm ${linkPath} && ${installCommandOf(cliRelease, linkPath)} && chmod +x ${linkPath}`,
    });
  }
  if (CliBuild.$is("Local")(cliBuild)) {
    return yield* new NotAReleaseBuild({
      reason: `This sbx was built from a checkout, at ${cliBuild.commit.slice(0, 7)}. Pull and build it again (bun run --filter @sbx/cli build), or put the release in its place:\n  ${installCommandOf(cliRelease, process.execPath)}`,
    });
  }
  return process.execPath;
});

/** What the downloaded binary says it is, which also shows it runs on this machine. */
const versionOf = Effect.fnUntraced(function* (binary: string, cliRelease: CliRelease) {
  const notRunning = (reason: string) =>
    new UpdateFailed({ reason: `The ${cliRelease.tag} binary didn't run here (${reason})` });
  const { stdout, stderr, exitCode } = yield* runProgram(binary, ["--version"]).pipe(
    Effect.mapError((platformError) => notRunning(platformError.message)),
  );
  const version = stdout.trim();
  if (exitCode !== 0 || !version.startsWith("sbx v")) {
    return yield* notRunning(stderr.trim() || `exit code ${exitCode}`);
  }
  return version;
});

const replaceBinary = Effect.fnUntraced(function* (binary: string, download: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  if (!isWindows) return yield* fileSystem.rename(download, binary);
  // Windows can't replace a running executable, but it can rename it.
  const previous = `${binary}.old`;
  yield* fileSystem.remove(previous, { force: true });
  yield* fileSystem.rename(binary, previous);
  yield* fileSystem
    .rename(download, binary)
    .pipe(Effect.tapError(() => fileSystem.rename(previous, binary).pipe(Effect.ignore)));
});

export const updateCommand = Command.make(
  "update",
  {},
  Effect.fn("update")(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (CliBuild.$is("Source")(cliBuild)) {
      return yield* new NotAReleaseBuild({
        reason:
          "This sbx runs from source with Bun, so git pull updates it. sbx update replaces a release binary.",
      });
    }
    const cliReleases = yield* CliReleases;
    const cliRelease = yield* cliReleases.latest(assetName);
    const binary = yield* replaceableBinary(cliRelease);
    if (digestOf(yield* fileSystem.readFile(binary)) === cliRelease.digest) {
      yield* Console.log(`sbx v${cliVersion} is the latest release, ${cliRelease.tag}.`);
      return;
    }

    // Next to the binary, so the rename that replaces it stays on one file system.
    const download = `${binary}.update`;
    const newVersion = yield* Effect.gen(function* () {
      yield* cliReleases.download(cliRelease, download);
      if (digestOf(yield* fileSystem.readFile(download)) !== cliRelease.digest) {
        return yield* new UpdateFailed({
          reason: `The downloaded ${assetName} isn't the one ${cliRelease.tag} lists`,
        });
      }
      yield* fileSystem.chmod(download, 0o755);
      const version = yield* versionOf(download, cliRelease);
      yield* replaceBinary(binary, download);
      return version;
    }).pipe(
      Effect.catchTag("PlatformError", (platformError) =>
        Effect.fail(new UpdateFailed({ reason: platformError.message })),
      ),
      Effect.onError(() => fileSystem.remove(download, { force: true }).pipe(Effect.ignore)),
    );
    yield* Console.log(
      `Updated ${binary} from sbx v${cliVersion} to ${newVersion}, the release ${cliRelease.tag}.`,
    );
    // The new binary, whose commands the completions list.
    const { stdout } = yield* runProgram(binary, ["completion-setup"]).pipe(
      Effect.orElseSucceed(() => ({ stdout: "" })),
    );
    if (stdout !== "") yield* Console.log(stdout.trimEnd());
  }),
).pipe(
  Command.withDescription(
    `Replace this sbx with the newest release, downloaded from ${CLI_RELEASES_REPOSITORY} on GitHub`,
  ),
  Command.provide(CliReleases.layer),
);
