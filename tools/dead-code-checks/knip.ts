import * as ChildProcess from "node:child_process";
import * as Path from "node:path";

type Named = { readonly name: string };

type KnipReport = {
  readonly issues: ReadonlyArray<{
    readonly file: string;
    readonly files: ReadonlyArray<Named>;
    readonly exports: ReadonlyArray<Named>;
    readonly types: ReadonlyArray<Named>;
  }>;
};

/**
 * Runs knip on `directory` (with the knip.jsonc there, when it has one) and lists what it
 * found: `file (unused file)`, `file: name (unused export)`, `file: Name (unused type)`.
 */
export const deadCodeIn = (knip: string, directory: string, flags: ReadonlyArray<string> = []) => {
  const run = ChildProcess.spawnSync(
    process.execPath,
    [knip, "--directory", directory, "--reporter", "json", "--no-progress", ...flags],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.stdout.trim() === "") {
    throw new Error(`knip printed no report: ${run.stderr}`);
  }
  const report: KnipReport = JSON.parse(run.stdout);
  return report.issues.flatMap((issue) =>
    issue.files
      .map(() => `${issue.file} (unused file)`)
      .concat(issue.exports.map((named) => `${issue.file}: ${named.name} (unused export)`))
      .concat(issue.types.map((named) => `${issue.file}: ${named.name} (unused type)`)),
  );
};

export const knipBin = (root: string) => Path.join(root, "node_modules/knip/bin/knip.js");
