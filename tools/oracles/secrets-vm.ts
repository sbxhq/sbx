import { spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";

import { SANDBOX_HOME } from "@sbx/contract";

/**
 * A VM for the secrets oracles, on this machine: what a provider would run in its sandbox, run by
 * the local bash. It registers no tests.
 *
 * It differs from a provider's sandbox only where the oracles don't look:
 *
 * - the sandbox user's home is a directory of its own, so a command never touches this machine's;
 * - there is no sandbox user, so `id -u <user>` says so, and `sudo`, `runuser` and `chown` only run
 *   what they are given (the oracles check the script, not who runs it);
 * - a login shell reads no profile (`--noprofile`), since this machine's profiles are slow and may
 *   print, which a sandbox's don't.
 */

const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "sbx-secrets-vm-"));
const home = Path.join(root, "home");
const shims = Path.join(root, "shims");
const dumps = Path.join(root, "dumps");
for (const directory of [home, shims, dumps]) Fs.mkdirSync(directory);
process.on("exit", () => Fs.rmSync(root, { recursive: true, force: true }));

const SHIMS: Readonly<Record<string, string>> = {
  id: `if [ "$1" = -u ] && [ -n "$2" ]; then exit 1; fi\nexec /usr/bin/id "$@"`,
  sudo: `while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done\nshift\nexec "$@"`,
  runuser: `while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done\nshift\nexec "$@"`,
  chown: "exit 0",
};
for (const [name, body] of Object.entries(SHIMS)) {
  Fs.writeFileSync(Path.join(shims, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

/**
 * Working directories a command may be given, made once: names a shell would split, quote or
 * expand if `cwd` reached it unquoted.
 */
export const WORKING_DIRECTORIES: ReadonlyArray<string> = [
  "plain",
  "with space",
  "it's",
  'dollar $HOME and "quotes"',
  "ünïcødé 🔑",
].map((name) => {
  const directory = Path.join(root, "work", name);
  Fs.mkdirSync(directory, { recursive: true });
  return directory;
});

const VM_ENV = {
  HOME: home,
  PATH: `${shims}:/usr/local/bin:/usr/bin:/bin`,
  LANG: "C.UTF-8",
};

const QUOTED_LOGIN_SHELL = "'/bin/bash' '-lc'";

/** The VM's own paths: the sandbox user's home is the VM's, and a login shell reads no profile. */
const inVm = (argument: string) =>
  argument
    .replaceAll(SANDBOX_HOME, home)
    .replaceAll(QUOTED_LOGIN_SHELL, "'/bin/bash' '--noprofile' '-lc'");

const argvInVm = (argv: ReadonlyArray<string>) =>
  argv.flatMap((argument, index) => {
    if (argument === "-lc" && (argv[index - 1] ?? "").endsWith("bash"))
      return ["--noprofile", "-lc"];
    return [inVm(argument)];
  });

export type VmRun = {
  readonly exitCode: number;
  /** Everything the command wrote, stdout then stderr. */
  readonly output: Buffer;
};

/** Runs an argument vector in the VM with `stdin`, as a provider's exec API does. */
export const runArgv = (
  argv: ReadonlyArray<string>,
  stdinBuffer: Buffer = Buffer.alloc(0),
): VmRun => {
  const [file = "", ...rest] = argvInVm(argv);
  const ran = spawnSync(file, rest, {
    input: stdinBuffer,
    env: VM_ENV,
    cwd: home,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (ran.error !== undefined) throw ran.error;
  return { exitCode: ran.status ?? -1, output: Buffer.concat([ran.stdout, ran.stderr]) };
};

/** Runs a command line with `bash -c`, as a provider's exec API that takes a string does. */
export const runCommandLine = (commandLine: string, stdinBuffer: Buffer = Buffer.alloc(0)) =>
  runArgv(["/bin/bash", "-c", commandLine], stdinBuffer);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;

/**
 * A text as the same on every run: the VM's directory and the random ids a client makes (a command
 * file's name, a request's tag) as placeholders, so two runs of a history observe the same.
 */
export const stableText = (text: string) =>
  text.replaceAll(root, "<vm>").replaceAll(UUID, "<uuid>");

/** Writes a file a provider's upload API was given, where the VM would. */
export const writeVmFile = (path: string, contentBuffer: Buffer) => {
  Fs.mkdirSync(Path.dirname(inVm(path)), { recursive: true });
  Fs.writeFileSync(inVm(path), contentBuffer);
};

let dumpCount = 0;

/** A fresh file a command can write what it saw to, for the oracle to read back. */
export const newDumpPath = () => {
  dumpCount += 1;
  return Path.join(dumps, `dump-${dumpCount}`);
};

/** What a command wrote to its dump file, or null when it wrote none. */
export const readDump = (path: string) => {
  if (!Fs.existsSync(path)) return null;
  return Fs.readFileSync(path);
};
