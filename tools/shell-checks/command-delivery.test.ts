import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";

import {
  commandArguments,
  commandFile,
  commandScript,
  commandSecretsOf,
  INCOMPLETE_SCRIPT_EXIT_CODE,
  REDACTED_MARKER,
  redactOutput,
  runWithOutputInFile,
  shellQuote,
} from "@sbx/server/connection/provider/shell";
import * as Duration from "effect/Duration";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vite-plus/test";

const TIMEOUT = Duration.seconds(10);
const SECRET = "it's a secret\n$HOME ☃";

/** Runs a provider's one command string as its shell would, with nothing on stdin. */
const runCommandString = (command: string) =>
  ChildProcess.spawnSync("bash", ["-c", command], { encoding: "utf8", timeout: 10_000 });

const runFromStdin = (script: string, input: string = script) => {
  const [command = "", ...args] = commandArguments(script, TIMEOUT);
  return ChildProcess.spawnSync(command, args, { encoding: "utf8", input, timeout: 10_000 });
};

describe("a command's script on stdin", () => {
  it("runs with its env and exit code, and only its length is an argument", () => {
    const script = commandScript({
      command: 'printf "%s" "$TOKEN"\nexit 23',
      cwd: "/tmp",
      env: { TOKEN: Redacted.make(SECRET), PLAIN: "plain" },
    });
    expect(commandArguments(script, TIMEOUT).join(" ")).not.toContain("secret");
    const command = runFromStdin(script);
    expect(command.status).toBe(23);
    expect(command.stdout).toBe(SECRET);
  });

  it("takes values longer than an argument may be", () => {
    const script = commandScript({
      command: 'printf "%s:%s" "${#FIRST}" "${#SECOND}"',
      env: { FIRST: "a".repeat(200_000), SECOND: "b".repeat(200_000) },
    });
    const command = runFromStdin(script);
    expect(command.status).toBe(0);
    expect(command.stdout).toBe("200000:200000");
  });

  it("runs nothing of a script cut short", () => {
    const script = commandScript({ command: "echo ran" });
    const command = runFromStdin(script, script.slice(0, -4));
    expect(command.status).toBe(INCOMPLETE_SCRIPT_EXIT_CODE);
    expect(command.stdout).toBe("");
  });
});

describe("a command's script in a file", () => {
  it("deletes the file before the command runs, and only the path is an argument", () => {
    const script = commandScript({
      command: 'test ! -e "$SCRIPT_PATH" || exit 1\nprintf "%s" "$TOKEN"\nexit 23',
      env: { TOKEN: Redacted.make(SECRET) },
    });
    const { path, command } = commandFile(script, TIMEOUT);
    expect(command).not.toContain("secret");
    FileSystem.writeFileSync(path, script);
    try {
      const run = runCommandString(`SCRIPT_PATH=${path} ${command}`);
      expect(run.status).toBe(23);
      expect(run.stdout).toBe(SECRET);
      expect(FileSystem.existsSync(path)).toBe(false);
    } finally {
      FileSystem.rmSync(path, { force: true });
    }
  });

  it("runs nothing when the upload is missing", () => {
    const { command } = commandFile(commandScript({ command: "echo ran" }), TIMEOUT);
    const run = runCommandString(command);
    expect(run.status).toBe(INCOMPLETE_SCRIPT_EXIT_CODE);
    expect(run.stdout).toBe("");
  });

  it("removes a script a server left behind long ago, and keeps a recent one", () => {
    const stray = commandFile("echo stray", TIMEOUT).path;
    const recent = commandFile("echo recent", TIMEOUT).path;
    FileSystem.writeFileSync(stray, "echo stray");
    FileSystem.writeFileSync(recent, "echo recent");
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    FileSystem.utimesSync(stray, anHourAgo, anHourAgo);
    const script = commandScript({ command: "true" });
    const { path, command } = commandFile(script, TIMEOUT);
    FileSystem.writeFileSync(path, script);
    try {
      expect(runCommandString(command).status).toBe(0);
      expect(FileSystem.existsSync(stray)).toBe(false);
      expect(FileSystem.existsSync(recent)).toBe(true);
    } finally {
      for (const leftOver of [stray, recent, path]) FileSystem.rmSync(leftOver, { force: true });
    }
  });
});

describe("a command with its output in a file", () => {
  const OUTPUT_COMMAND = 'read -r line; echo "$line"; sleep 1.5; echo last; sleep 8 & exit 23';

  it.each([false, true])(
    "keeps its stdin and exit code, and never waits for what it left running (live: %s)",
    (live) => {
      const runner = runWithOutputInFile({
        run: `bash -c ${shellQuote(OUTPUT_COMMAND)}`,
        tailBytes: 1000,
        live,
      });
      const command = ChildProcess.spawnSync("bash", ["-c", runner], {
        encoding: "utf8",
        input: "from stdin\n",
        timeout: 6000,
      });
      expect(command.status).toBe(23);
      expect(command.stdout).toBe("from stdin\nlast\n");
    },
  );

  it("prints as the command does when live, and only the end of a burst", () => {
    const runner = runWithOutputInFile({
      run: `bash -c 'seq 1 5000; sleep 2.5; date +%s%N'`,
      tailBytes: 10,
      live: true,
    });
    const command = ChildProcess.spawnSync(
      "bash",
      [
        "-c",
        `bash -c ${shellQuote(runner)} | while read -r line; do echo "$line $(date +%s)"; done`,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    const printed = command.stdout.trim().split("\n");
    expect(printed.length).toBeLessThan(5);
    const [, firstAt] = (printed[0] ?? "").split(" ");
    const [, lastAt] = (printed.at(-1) ?? "").split(" ");
    expect(Number(lastAt) - Number(firstAt)).toBeGreaterThanOrEqual(1);
  });
});

describe("redacting a command's output", () => {
  it("replaces every secret value, from env and from the secrets inside other values", () => {
    const secrets = commandSecretsOf({
      env: { TOKEN: Redacted.make("token-value"), PLAIN: "plain-value" },
      secrets: [Redacted.make("password")],
    });
    expect(secrets).toEqual(["token-value", "password"]);
    expect(redactOutput("token-value, plain-value, postgres://u:password@host", secrets)).toBe(
      `${REDACTED_MARKER}, plain-value, postgres://u:${REDACTED_MARKER}@host`,
    );
  });

  it("replaces the end of a secret a cut-off output starts with", () => {
    expect(redactOutput("cret-value\nnext line", ["a-secret-value"])).toBe(
      `${REDACTED_MARKER}\nnext line`,
    );
  });

  it("replaces a secret that holds another whole", () => {
    expect(redactOutput("AUTH: basic abc", ["abc", "AUTH: basic abc"])).toBe(REDACTED_MARKER);
  });
});
