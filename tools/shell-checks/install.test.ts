import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as FileSystem from "node:fs";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";

import { describe, expect, it } from "vite-plus/test";

/*
 * `install.sh` reads GitHub's JSON without a JSON parser, and GitHub answers it indented or on one
 * line.
 */

const installer = Path.resolve(import.meta.dirname, "../../apps/web/public/install.sh");

const binary = "#!/bin/sh\n";
const digest = `sha256:${createHash("sha256").update(binary).digest("hex")}`;
const assetNames = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].map(
  (platform) => `sbx-${platform}`,
);

const cliRelease = {
  tag_name: "cli-v0.2.0",
  prerelease: false,
  assets: assetNames.map((name) => ({ name, uploader: { login: "someone" }, digest })),
  body: 'A note, with {"tag_name": "cli-v9.9.9", "digest": "sha256:0"} in it',
};
const releases = [
  { tag_name: "app-v0.9.0", prerelease: false, assets: [], body: "" },
  { tag_name: "cli-v0.3.0", prerelease: true, assets: [], body: "" },
  cliRelease,
  { ...cliRelease, tag_name: "cli-v0.1.0" },
];

/** Runs the installer in a home of its own, with a `curl` that answers as GitHub does. */
const install = (indentation: number) => {
  const home = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "sbx-install-"));
  const write = (name: string, text: string) =>
    FileSystem.writeFileSync(Path.join(home, name), text, { mode: 0o755 });
  write("releases", JSON.stringify(releases, null, indentation));
  write("release", JSON.stringify(cliRelease, null, indentation));
  write("binary", binary);
  write(
    "curl",
    `#!/bin/sh
for argument; do url=$argument; done
case "$url" in
  */releases\\?*) cat "$HOME/releases" ;;
  */releases/tags/cli-v0.2.0) cat "$HOME/release" ;;
  */releases/download/cli-v0.2.0/*) cp "$HOME/binary" "$3" ;;
  *) exit 22 ;;
esac
`,
  );
  const output = execFileSync("sh", [installer], {
    encoding: "utf8",
    env: { HOME: home, PATH: `${home}:${process.env["PATH"]}` },
  });
  return { output, installed: FileSystem.readFileSync(Path.join(home, ".local/bin/sbx"), "utf8") };
};

describe("install.sh", () => {
  it.each([
    ["indented", 2],
    ["on one line", 0],
  ])("installs the newest CLI release from JSON %s", (_format, indentation) => {
    const { output, installed } = install(indentation);
    expect(output).toContain("Downloading sbx 0.2.0 ");
    expect(installed).toBe(binary);
  });
});
