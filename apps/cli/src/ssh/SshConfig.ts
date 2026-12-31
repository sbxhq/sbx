import { homedir } from "node:os";

import { type SandboxDetails, SandboxStates } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Schedule from "effect/Schedule";

import { isCompiled } from "../cliBuild.ts";
import { SshConfigUnwritable, SshUnavailable } from "../errors.ts";

const BLOCK_START = "# sbx: start";
const BLOCK_END = "# sbx: end";

/** `ssh` reads `%` as the start of a token, and splits a value at spaces unless it is quoted. */
const configWord = (word: string) => `"${word.replaceAll("%", "%%")}"`;

/**
 * How `ssh` runs this CLI as its ProxyCommand: the compiled binary itself, or Bun with this script
 * when it runs from the repository.
 */
const proxyCommandOf = () => {
  const command = [process.execPath];
  const [, script] = process.argv;
  if (!isCompiled() && script !== undefined) command.push(script);
  return `${command.map(configWord).join(" ")} ssh --stdio %h`;
};

/** The entries' block in a config file, replacing the one there; none when there's none to replace. */
const withBlock = (config: string, block: string, onlyIfPresent: boolean) => {
  const start = config.indexOf(BLOCK_START);
  const end = config.indexOf(BLOCK_END, start);
  if (start !== -1 && end !== -1) {
    return `${config.slice(0, start)}${block}${config.slice(end + BLOCK_END.length)}`;
  }
  if (onlyIfPresent) return null;
  // First, since `ssh` takes the first value it finds for each option: a `Host *` further down
  // can't change sbx's.
  if (config.trim() === "") return `${block}\n`;
  return `${block}\n\n${config}`;
};

/**
 * `~/.ssh/config`'s entry for each sandbox the person gets into, between `# sbx: start` and `# sbx: end`, which the
 * host pickers of editors and agent apps list; `sbx ssh` passes the same options on `ssh`'s
 * command line. The key is the CLI's own: sshd in a VM lets in whoever sbx's relay lets through.
 */
export class SshConfig extends Context.Service<SshConfig>()("@sbx/cli/ssh/SshConfig", {
  make: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const keyFile = path.join(homedir(), ".config", "sbx", "id_ed25519");
    const sshDirectory = path.join(homedir(), ".ssh");
    const configFile = path.join(sshDirectory, "config");

    const sshOptions: ReadonlyArray<readonly [string, string]> = [
      ["ProxyCommand", proxyCommandOf()],
      ["IdentityFile", configWord(keyFile)],
      ["IdentitiesOnly", "yes"],
      // The relay picks the VM by the sandbox's id, over TLS to sbx, so there is no host to trust.
      ["StrictHostKeyChecking", "no"],
      ["UserKnownHostsFile", "/dev/null"],
      ["LogLevel", "ERROR"],
      // Waking a sandbox takes longer than `ssh`'s default.
      ["ConnectTimeout", "120"],
      ["ServerAliveInterval", "30"],
    ];

    const ensureKey = Effect.gen(function* () {
      if (yield* fileSystem.exists(keyFile)) return;
      yield* fileSystem.makeDirectory(path.dirname(keyFile), { recursive: true, mode: 0o700 });
      const exitCode = yield* spawner.exitCode(
        ChildProcess.make(
          "ssh-keygen",
          ["-q", "-t", "ed25519", "-N", "", "-C", "sbx", "-f", keyFile],
          // With a terminal it would ask whether to overwrite a key another sbx made meanwhile.
          { stdin: "ignore" },
        ),
      );
      if (exitCode !== 0 && !(yield* fileSystem.exists(keyFile))) {
        return yield* new SshUnavailable({ reason: `ssh-keygen couldn't make ${keyFile}` });
      }
    }).pipe(
      Effect.catchTag("PlatformError", () =>
        Effect.fail(new SshUnavailable({ reason: "ssh-keygen isn't on the PATH" })),
      ),
    );

    /** The entries' options as `ssh`'s arguments, for running it without them. */
    const optionArguments = sshOptions.flatMap(([name, value]) => ["-o", `${name}=${value}`]);

    const blockOf = (sandboxes: ReadonlyArray<SandboxDetails>) => {
      const entries = sandboxes
        .filter((sandboxDetails) => sandboxDetails.state !== SandboxStates.Deleting)
        .map((sandboxDetails) =>
          [
            `Host ${sandboxDetails.sshHost}`,
            `  HostName ${sandboxDetails.id}`,
            `  User ${sandboxDetails.sshUser}`,
            ...sshOptions.map(([name, value]) => `  ${name} ${value}`),
          ].join("\n"),
        );
      // `Host *` closes the last entry, so options after the block apply to every host again.
      return [
        BLOCK_START,
        "# sbx ssh-config writes this block and replaces it whole. Edit outside it.",
        ...entries.map((entry) => `${entry}\n`),
        "Host *",
        BLOCK_END,
      ].join("\n");
    };

    const replaceConfig = Effect.fnUntraced(function* (
      target: string,
      exists: boolean,
      rewritten: (config: string) => string | null,
    ) {
      let config = "";
      let mode = 0o600;
      if (exists) {
        config = yield* fileSystem.readFileString(target);
        mode = (yield* fileSystem.stat(target)).mode & 0o777;
      }
      const next = rewritten(config);
      if (next === null || next === config) return false;
      const temporary = `${target}.sbx-${process.pid}`;
      yield* fileSystem.writeFileString(temporary, next, { mode });
      yield* fileSystem.chmod(temporary, mode);
      yield* fileSystem.rename(temporary, target);
      return true;
    });

    /** Writes the config through a temporary file and a rename, under a lock other sbx runs respect. */
    const rewrite = Effect.fnUntraced(
      function* (rewritten: (config: string) => string | null) {
        yield* fileSystem.makeDirectory(sshDirectory, { recursive: true, mode: 0o700 });
        const exists = yield* fileSystem.exists(configFile);
        // A config that links to a dotfiles repository stays a link.
        let target = configFile;
        if (exists) target = yield* fileSystem.realPath(configFile);
        const lock = `${target}.sbx-lock`;
        const takeLock = fileSystem
          .makeDirectory(lock)
          .pipe(Effect.retry(Schedule.spaced("100 millis").pipe(Schedule.upTo({ times: 50 }))));
        return yield* Effect.acquireUseRelease(
          takeLock,
          () => replaceConfig(target, exists, rewritten),
          () => fileSystem.remove(lock, { recursive: true }).pipe(Effect.ignore),
        );
      },
      Effect.mapError(
        (platformError) =>
          new SshConfigUnwritable({ path: configFile, reason: platformError.message }),
      ),
    );

    /** Writes these sandboxes into the block, adding it when it isn't there. */
    const write = (sandboxes: ReadonlyArray<SandboxDetails>) =>
      rewrite((config) => withBlock(config, blockOf(sandboxes), false)).pipe(Effect.as(configFile));

    /** Brings the block up to date, if the person added it: commands that list sandboxes do. */
    const refresh = (sandboxes: ReadonlyArray<SandboxDetails>) =>
      rewrite((config) => withBlock(config, blockOf(sandboxes), true));

    const remove = rewrite(
      (config) => withBlock(config, "", true)?.replace(/^\n+/u, "") ?? null,
    ).pipe(Effect.as(configFile));

    return { keyFile, ensureKey, optionArguments, write, refresh, remove };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
