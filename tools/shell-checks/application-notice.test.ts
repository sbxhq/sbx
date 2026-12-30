import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";

import { AgentVendorId } from "@sbx/contract";
import { agentRunnerOf } from "@sbx/server/agent/runner/agentRunnerOf";
import { applicationNoticeHookOf } from "@sbx/server/sandbox/operation/applicationNoticeHookOf";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const NOTICE_TEXT = "sbx: this sandbox's app is up\n";
const NOTICE_PATH = "/var/lib/sbx/application/notice";

const noticeScript = FileSystem.readFileSync(
  new URL("../../apps/server/src/sandbox/operation/scripts/application-notice.sh", import.meta.url),
  "utf8",
);

let home = "";

const writeNotice = (noticeId: string) =>
  FileSystem.writeFileSync(Path.join(home, "notice"), `${noticeId}\n${NOTICE_TEXT}`);

/** What a command in a VM's shell prints besides its own output, with `env` set in that shell. */
const shellPrints = (env: Readonly<Record<string, string>> = {}) => {
  const run = ChildProcess.spawnSync("bash", ["-uc", "true"], {
    encoding: "utf8",
    // Bash takes a socket on stdin for a remote login and reads this machine's bash.bashrc too.
    stdio: ["ignore", "pipe", "pipe"],
    // Only these variables: an agent running this test has its own marker set.
    env: { PATH: process.env["PATH"], HOME: home, BASH_ENV: Path.join(home, "hook.sh"), ...env },
  });
  expect(run.status).toBe(0);
  return run.stderr;
};

beforeEach(() => {
  home = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "application-notice-"));
  const hook = applicationNoticeHookOf(noticeScript);
  expect(hook).toContain(NOTICE_PATH);
  FileSystem.writeFileSync(
    Path.join(home, "hook.sh"),
    hook.replaceAll(NOTICE_PATH, Path.join(home, "notice")),
  );
  writeNotice("3:healthy");
});

afterEach(() => {
  FileSystem.rmSync(home, { recursive: true, force: true });
});

describe("the notice about the app", () => {
  it.each(AgentVendorId.literals)(
    "reaches the %s agent once after another shell read it",
    (agentVendorId) => {
      const agentEnv = { [agentRunnerOf(agentVendorId).agentCommandMarker]: "1" };
      expect(shellPrints()).toBe(NOTICE_TEXT);
      expect(shellPrints()).toBe("");
      expect(shellPrints(agentEnv)).toBe(NOTICE_TEXT);
      expect(shellPrints(agentEnv)).toBe("");
      writeNotice("4:healthy");
      expect(shellPrints(agentEnv)).toBe(NOTICE_TEXT);
      expect(shellPrints()).toBe(NOTICE_TEXT);
    },
  );
});
