import {
  failedStepOf,
  letsIn,
  PROBE_PROCESS,
  type SandboxDetails,
  SandboxId,
  SSH_APP_NAMES,
  SshApp,
  startWordsOf,
} from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";

import { AppDidNotOpen, CreatorOnlySandbox, SshUnavailable } from "../errors.ts";
import { openCommandOf } from "../openCommandOf.ts";
import { listSandboxes } from "../sandbox/listSandboxes.ts";
import { sandboxNamed } from "../sandbox/sandboxNamed.ts";
import { SbxClient } from "../SbxClient.ts";
import { Relay } from "./Relay.ts";
import processLogsScript from "./scripts/process-logs.sh" with { type: "text" };
import { SshConfig } from "./SshConfig.ts";

const decodeSandboxId = Schema.decodeUnknownOption(SandboxId);

export const sandboxArgument = Argument.String("sandbox").pipe(
  Argument.withDescription("Its name, its SSH host, its id, or the start of one"),
);

const commandLayer = Relay.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(SbxClient.layer, SshConfig.layer)),
);

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * The sandbox a command names, once the person may get into it, with the CLI's key made and the
 * entries in `~/.ssh/config` up to date; `addEntries` adds them when the person hasn't, for an app
 * that reads them.
 */
const sandboxFor = Effect.fnUntraced(function* (sandboxName: string, addEntries: boolean) {
  const { sandboxes, userId, sandboxesToEnter } = yield* listSandboxes(yield* SbxClient);
  const sandboxDetails = yield* sandboxNamed(sandboxName, sandboxes);
  if (!letsIn(sandboxDetails, userId)) {
    return yield* new CreatorOnlySandbox({ sshHost: sandboxDetails.sshHost });
  }
  const sshConfig = yield* SshConfig;
  yield* sshConfig.ensureKey;
  if (addEntries) yield* sshConfig.write(sandboxesToEnter);
  else yield* sshConfig.refresh(sandboxesToEnter);
  return sandboxDetails;
});

/**
 * The sandbox's previews, on stderr so that what a command prints stays its own, and written as
 * they are: Bun prints `console.error` in red on a terminal.
 */
const showPreviews = (sandboxDetails: SandboxDetails) => {
  const { previews } = sandboxDetails;
  if (previews.length === 0) return Effect.void;
  const nameWidth = Math.max(...previews.map((preview) => preview.name.length));
  const lines = previews.map((preview) => `  ${preview.name.padEnd(nameWidth)}  ${preview.url}`);
  return Effect.sync(() => {
    process.stderr.write(["Previews:", ...lines, ""].join("\n"));
  });
};

/** Where its start is, or why its app isn't up, on stderr: the logs alone don't say. */
const showStart = (sandboxDetails: SandboxDetails) => {
  const { sshHost, status, startProgress } = sandboxDetails;
  const failedStep = failedStepOf(sandboxDetails);
  let line = `${sshHost}: ${status}`;
  if (failedStep !== null) line = `${line}. ${failedStep}`;
  else if (startProgress !== null) line = `${line}, ${startWordsOf(startProgress)}`;
  else return Effect.void;
  return Effect.sync(() => {
    process.stderr.write(`${line}\n`);
  });
};

/** Runs `ssh` into the sandbox on this terminal; its exit code becomes this command's. */
const runSsh = Effect.fnUntraced(function* (
  sandboxDetails: SandboxDetails,
  options: ReadonlyArray<string>,
  remoteCommand: ReadonlyArray<string>,
) {
  const sshConfig = yield* SshConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(
        "ssh",
        [
          ...sshConfig.optionArguments,
          "-l",
          sandboxDetails.sshUser,
          ...options,
          sandboxDetails.id,
          ...remoteCommand,
        ],
        { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
      ),
    )
    .pipe(
      Effect.catchTag("PlatformError", () =>
        Effect.fail(new SshUnavailable({ reason: "ssh isn't on the PATH" })),
      ),
    );
  // ssh has said why it failed, if it did.
  process.exitCode = exitCode;
});

export const sshCommand = Command.make(
  "ssh",
  {
    stdio: Flag.Boolean("stdio").pipe(
      Flag.withDescription(
        "Carry an SSH connection over stdin and stdout: the ProxyCommand sbx ssh-config writes",
      ),
      Flag.withDefault(false),
    ),
    sandbox: sandboxArgument,
    command: Argument.String("command").pipe(
      Argument.withDescription("What to run instead of a shell"),
      Argument.variadic(),
    ),
  },
  Effect.fn("ssh")(function* ({ stdio, sandbox, command }) {
    const relay = yield* Relay;
    const sandboxId = decodeSandboxId(sandbox);
    // As ssh's ProxyCommand, with the id the entry names: straight to the relay.
    if (stdio && Option.isSome(sandboxId)) return yield* relay.carryStdio(sandboxId.value);
    const sandboxDetails = yield* sandboxFor(sandbox, false);
    if (stdio) return yield* relay.carryStdio(sandboxDetails.id);
    // Here rather than in its ProxyCommand, where ssh gives up on a start sooner than it takes.
    yield* relay.waitUntilReachable(sandboxDetails.id);
    if (command.length === 0) yield* showPreviews(sandboxDetails);
    yield* runSsh(sandboxDetails, [], command);
  }),
).pipe(
  Command.withDescription("Open a shell in a sandbox, or run a command there, waking it first"),
  Command.provide(commandLayer),
);

export const sshConfigCommand = Command.make(
  "ssh-config",
  {
    remove: Flag.Boolean("remove").pipe(
      Flag.withDescription("Take sbx's entries out of ~/.ssh/config"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("ssh-config")(function* ({ remove }) {
    const sshConfig = yield* SshConfig;
    if (remove) {
      const configFile = yield* sshConfig.remove;
      yield* Console.log(`Took sbx's entries out of ${configFile}.`);
      return;
    }
    // Made here rather than for the whole command, since taking the entries out needs no sign-in.
    const { sandboxes, sandboxesToEnter } = yield* listSandboxes(yield* SbxClient.make);
    yield* sshConfig.ensureKey;
    const configFile = yield* sshConfig.write(sandboxesToEnter);
    if (sandboxes.length === 0) {
      yield* Console.log(
        `${configFile} has sbx's block, empty: the organization has no sandboxes yet.`,
      );
      return;
    }
    if (sandboxesToEnter.length === 0) {
      yield* Console.log(
        `${configFile} has sbx's block, empty: you get into the sandboxes you create and pull requests', and there are none yet.`,
      );
      return;
    }
    const [firstSandbox] = sandboxesToEnter;
    yield* Console.log(
      [
        `${configFile} has an entry for each sandbox you get into:`,
        ...sandboxesToEnter.map((sandboxDetails) => `  ${sandboxDetails.sshHost}`),
        "",
        `Open one with ssh ${firstSandbox?.sshHost ?? "<host>"}, or pick it in your editor's remote hosts.`,
        "sbx sandbox create, list and delete, and sbx ssh keep the entries up to date.",
      ].join("\n"),
    );
  }),
).pipe(
  Command.withDescription(
    "Add an SSH host for each sandbox you get into to ~/.ssh/config, for ssh, editors and agent apps",
  ),
  Command.provide(SshConfig.layer),
);

const MAX_PORT = 65_535;

/** `5173`, or `15432:5432` to listen here on another port than the sandbox's. */
const PortForward = Schema.String.check(
  Schema.isPattern(/^\d{1,5}(:\d{1,5})?$/u, {
    message: "A port, or a port here and the sandbox's: 5173 or 15432:5432",
  }),
  Schema.makeFilter(
    (portForward: string) =>
      portForward.split(":").every((port) => Number(port) >= 1 && Number(port) <= MAX_PORT) ||
      `Ports go from 1 to ${MAX_PORT}`,
  ),
);

const portsOf = (portForward: string) => {
  const [localPort = "", sandboxPort = localPort] = portForward.split(":");
  return { localPort, sandboxPort };
};

export const forwardCommand = Command.make(
  "forward",
  {
    sandbox: sandboxArgument,
    ports: Argument.String("port").pipe(
      Argument.withDescription(
        "A port in the sandbox, served on the same one here, or <port here>:<port in the sandbox>",
      ),
      Argument.withSchema(PortForward),
      Argument.atLeast(1),
    ),
  },
  Effect.fn("forward")(function* ({ sandbox, ports }) {
    const sandboxDetails = yield* sandboxFor(sandbox, false);
    const forwards = ports.map(portsOf);
    yield* (yield* Relay).waitUntilReachable(sandboxDetails.id);
    yield* Console.log(
      [
        ...forwards.map(
          ({ localPort, sandboxPort }) =>
            `localhost:${localPort} → port ${sandboxPort} in ${sandboxDetails.sshHost}`,
        ),
        "Ctrl-C stops forwarding.",
      ].join("\n"),
    );
    yield* runSsh(
      sandboxDetails,
      [
        "-N",
        "-o",
        "ExitOnForwardFailure=yes",
        ...forwards.flatMap(({ localPort, sandboxPort }) => [
          "-L",
          `${localPort}:localhost:${sandboxPort}`,
        ]),
      ],
      [],
    );
  }),
).pipe(
  Command.withDescription("Serve a sandbox's ports on this machine, over one SSH connection"),
  Command.provide(commandLayer),
);

export const logsCommand = Command.make(
  "logs",
  {
    follow: Flag.Boolean("follow").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Keep printing new lines until Ctrl-C"),
      Flag.withDefault(false),
    ),
    tail: Flag.Int("tail").pipe(
      Flag.withAlias("n"),
      Flag.withDescription("Print only this many of the last lines"),
      Flag.optional,
    ),
    sandbox: sandboxArgument,
    processName: Argument.String("process").pipe(
      Argument.withDescription("One of the recipe's processes. Without one, lists them"),
      Argument.optional,
    ),
  },
  Effect.fn("logs")(function* ({ follow, tail, sandbox, processName }) {
    const { id: sandboxId } = yield* sandboxFor(sandbox, false);
    yield* (yield* Relay).waitUntilReachable(sandboxId);
    // Read again: the start went on while this waited.
    const sbx = yield* SbxClient;
    const sandboxDetails = yield* sbx.call(sbx.client.sandbox.get({ params: { sandboxId } }));
    yield* showStart(sandboxDetails);
    const scriptArguments = [PROBE_PROCESS, String(follow)];
    if (Option.isSome(processName)) scriptArguments.push(processName.value);
    if (Option.isSome(processName) && follow) scriptArguments.push("--follow");
    if (Option.isSome(processName) && Option.isSome(tail)) {
      scriptArguments.push("--tail", String(tail.value));
    }
    // A terminal on the far end ends the remote process with the connection, on Ctrl-C.
    const sshOptions: Array<string> = [];
    if (follow && process.stdin.isTTY) sshOptions.push("-t");
    yield* runSsh(sandboxDetails, sshOptions, [
      ["bash", "-c", processLogsScript, "sbx-logs", ...scriptArguments].map(shellQuote).join(" "),
    ]);
  }),
).pipe(
  Command.withDescription(
    "Print a sandbox's process logs, setup's output while it runs, or the list of its processes",
  ),
  Command.provide(commandLayer),
);

const appLinkOf = (sshApp: Exclude<SshApp, "ssh">, sandboxDetails: SandboxDetails) => {
  const { sshHost, checkoutPath } = sandboxDetails;
  if (sshApp === "zed") return `zed://ssh/${sshHost}${checkoutPath}`;
  if (sshApp === "claude") {
    const query = new URLSearchParams({ ssh_host: sshHost, ssh_folder: checkoutPath });
    return `claude://code/new?${query.toString()}`;
  }
  const scheme = { code: "vscode", cursor: "cursor" }[sshApp];
  return `${scheme}://vscode-remote/ssh-remote+${sshHost}${checkoutPath}`;
};

export const openCommand = Command.make(
  "open",
  {
    sshApp: Flag.Literals("in", SshApp.literals).pipe(
      Flag.withDescription("A shell, VS Code, Cursor, Zed or Claude's desktop app"),
      Flag.withDefault("ssh"),
    ),
    sandbox: sandboxArgument,
  },
  Effect.fn("open")(function* ({ sshApp, sandbox }) {
    const sandboxDetails = yield* sandboxFor(sandbox, sshApp !== "ssh");
    // An app gives up on a connection sooner than waking takes (T3 Code after ten seconds).
    yield* (yield* Relay).waitUntilReachable(sandboxDetails.id);
    yield* showPreviews(sandboxDetails);
    if (sshApp === "ssh") {
      return yield* runSsh(
        sandboxDetails,
        ["-t"],
        // oxlint-disable-next-line sbx/plain-copy -- a shell command run in the sandbox, not copy
        [`cd ${shellQuote(sandboxDetails.checkoutPath)}; exec "$SHELL" -l`],
      );
    }
    const appLink = appLinkOf(sshApp, sandboxDetails);
    yield* Console.log(`Opening ${sandboxDetails.sshHost} in ${SSH_APP_NAMES[sshApp]}…`);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const exitCode = yield* spawner.exitCode(openCommandOf(appLink)).pipe(
      Effect.timeout(Duration.seconds(10)),
      Effect.orElseSucceed(() => 1),
    );
    if (exitCode !== 0) {
      return yield* new AppDidNotOpen({ appName: SSH_APP_NAMES[sshApp], appLink });
    }
  }),
).pipe(
  Command.withDescription(
    "Open a sandbox's checkout in a shell, an editor or Claude's desktop app, waking it first",
  ),
  Command.provide(commandLayer),
);
