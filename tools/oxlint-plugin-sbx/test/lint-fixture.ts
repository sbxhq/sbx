import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";
import * as Module from "node:module";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";
import * as Url from "node:url";

// oxlint comes with vite-plus; resolve it through vite-plus so the package manager's layout doesn't matter.
const oxlintPackage = Module.createRequire(
  Module.createRequire(import.meta.url).resolve("vite-plus/package.json"),
).resolve("oxlint/package.json");
const oxlint = Path.join(Path.dirname(oxlintPackage), "bin", "oxlint");
const plugin = Url.fileURLToPath(new URL("../index.ts", import.meta.url));

export interface LintResult {
  readonly failed: boolean;
  readonly output: string;
}

export const lintFixture = (
  source: string,
  rules: Record<string, unknown>,
  filename = "fixture.ts",
  files: Record<string, string> = {},
): LintResult => {
  const directory = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "sbx-lint-"));
  try {
    for (const [path, content] of Object.entries({ ...files, [filename]: source })) {
      FileSystem.mkdirSync(Path.dirname(Path.join(directory, path)), { recursive: true });
      FileSystem.writeFileSync(Path.join(directory, path), content);
    }
    FileSystem.writeFileSync(
      Path.join(directory, ".oxlintrc.json"),
      JSON.stringify({ categories: {}, jsPlugins: [plugin], rules }),
    );
    const oxlintRun = ChildProcess.spawnSync(oxlint, ["-c", ".oxlintrc.json", filename], {
      cwd: directory,
      encoding: "utf8",
    });
    return { failed: oxlintRun.status !== 0, output: `${oxlintRun.stdout}${oxlintRun.stderr}` };
  } finally {
    FileSystem.rmSync(directory, { recursive: true, force: true });
  }
};
