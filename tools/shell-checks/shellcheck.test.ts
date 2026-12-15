import * as FileSystem from "node:fs";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { shellcheckFindings, shellScriptsUnder } from "./shellcheck.ts";

const apps = Url.fileURLToPath(new URL("../../apps/", import.meta.url));

describe("shell scripts", () => {
  it("pass ShellCheck", () => {
    const scripts = shellScriptsUnder(apps);
    expect(scripts.length).toBeGreaterThan(0);
    expect(shellcheckFindings(scripts)).toEqual([]);
  });

  it("reports a script with a finding", () => {
    const directory = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "shell-checks-"));
    const script = Path.join(directory, "unquoted.sh");
    FileSystem.writeFileSync(script, "#!/usr/bin/env bash\nrm $1\n");
    expect(shellcheckFindings([script]).join("\n")).toContain("SC2086");
  });
});
