import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";
import * as Path from "node:path";
import * as Url from "node:url";

/** The ShellCheck release every check runs, so a new release can't change what passes. */
const SHELLCHECK_VERSION = "v0.11.0";

/** The release's name for this machine, as `<system>.<architecture>`. */
const releasePlatform = () => {
  let system = "linux";
  if (process.platform === "darwin") system = "darwin";
  let architecture = "x86_64";
  if (process.arch === "arm64") architecture = "aarch64";
  return `${system}.${architecture}`;
};

/**
 * The pinned ShellCheck binary, downloaded once into `node_modules/.cache`. With `curl`, which goes
 * through a configured proxy where Node's own requests don't.
 */
const shellcheckBinary = () => {
  const cacheDirectory = Url.fileURLToPath(
    new URL(`node_modules/.cache/shellcheck-${SHELLCHECK_VERSION}/`, import.meta.url),
  );
  const binary = Path.join(cacheDirectory, `shellcheck-${SHELLCHECK_VERSION}`, "shellcheck");
  if (FileSystem.existsSync(binary)) return binary;
  FileSystem.mkdirSync(cacheDirectory, { recursive: true });
  const archive = `https://github.com/koalaman/shellcheck/releases/download/${SHELLCHECK_VERSION}/shellcheck-${SHELLCHECK_VERSION}.${releasePlatform()}.tar.xz`;
  ChildProcess.execFileSync(
    "bash",
    ["-c", 'curl -fsSL "$1" | tar -xJ -C "$2"', "_", archive, cacheDirectory],
    { stdio: "inherit" },
  );
  return binary;
};

/** Every shell script under `directory`, `node_modules` aside. */
export const shellScriptsUnder = (directory: string): Array<string> =>
  FileSystem.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = Path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") return [];
      return shellScriptsUnder(path);
    }
    if (entry.name.endsWith(".sh")) return [path];
    return [];
  });

/** ShellCheck's findings for the scripts, empty when there are none; `excluded` are codes it skips. */
export const shellcheckFindings = (
  scripts: ReadonlyArray<string>,
  excluded: ReadonlyArray<string> = [],
) => {
  const exclusions = excluded.map((code) => `--exclude=${code}`);
  const run = ChildProcess.spawnSync(
    shellcheckBinary(),
    ["--format=gcc", ...exclusions, ...scripts],
    { encoding: "utf8" },
  );
  // 1 means it found something; anything else means it couldn't check every script.
  if (run.error !== undefined || run.signal !== null || (run.status !== 0 && run.status !== 1)) {
    throw new Error(
      `ShellCheck didn't run to the end (status ${run.status}, signal ${run.signal}): ${run.stderr}`,
      { cause: run.error },
    );
  }
  return run.stdout.split("\n").filter((line) => line !== "");
};
