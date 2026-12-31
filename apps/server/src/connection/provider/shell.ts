import * as Crypto from "node:crypto";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** A value as one single-quoted shell word. */
export const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * A script as one line that runs it in a login shell, as `exec` does, so it finds mise's tools. The
 * script travels in base64, which no shell reads as syntax, since a Dockerfile's `RUN` ends at a
 * line break.
 */
export const loginShellCommand = (script: string) =>
  `bash -lc "$(echo ${Buffer.from(script).toString("base64")} | base64 -d)"`;

/** An `exec` env value: a secret one is redacted from the command's output. */
export type CommandEnvValue = string | Redacted.Redacted;

const plainValueOf = (commandEnvValue: CommandEnvValue) => {
  if (typeof commandEnvValue === "string") return commandEnvValue;
  return Redacted.value(commandEnvValue);
};

/**
 * The script a provider client runs for `exec`: stderr folded into stdout (so the output reads in
 * the order it was written), the environment exported, then the command in `cwd`. Every provider
 * runs the same script, so a command behaves the same on each. It holds every env value, secrets
 * included, so it reaches the VM only on stdin or in a file, never in a command's arguments.
 */
export const commandScript = ({
  command,
  cwd,
  env = {},
}: {
  readonly command: string;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, CommandEnvValue>> | undefined;
}) => {
  const lines = ["exec 2>&1"];
  for (const [name, value] of Object.entries(env))
    lines.push(`export ${name}=${shellQuote(plainValueOf(value))}`);
  if (cwd !== undefined) lines.push(`cd ${shellQuote(cwd)} || exit 1`);
  lines.push(command);
  return lines.join("\n");
};

/** The caller's deadline normally ends a command first; the VM's ends one whose server went away. */
const VM_DEADLINE_GRACE = Duration.seconds(30);

/** A script cut short exits with this, having run nothing. */
export const INCOMPLETE_SCRIPT_EXIT_CODE = 125;

/**
 * A login shell that reads exactly the script's bytes from stdin, so a script cut short runs
 * nothing, under a deadline in the VM that also ends its process group. Only the script's length
 * is an argument.
 */
export const commandArguments = (script: string, timeout: Duration.Duration) => [
  "/usr/bin/timeout",
  "--kill-after=5s",
  `${Math.ceil(Duration.toSeconds(Duration.sum(timeout, VM_DEADLINE_GRACE)))}s`,
  "/bin/bash",
  "-lc",
  `IFS= LC_ALL=C read -r -N ${Buffer.byteLength(script)} script || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}; eval "$script" </dev/null`,
];

/**
 * Runs `run` with its output in a file only its owner reads, prints the file's last `tailBytes` and
 * exits as `run` did. Never straight to the provider's stream: that stays open while anything holds
 * it, so a process the command left running (`cmd &`) would hold it until the deadline. When `live`,
 * the output is printed as it is written, at most `tailBytes` a second, so a long build can be
 * followed.
 */
export const runWithOutputInFile = ({
  run,
  tailBytes,
  live,
}: {
  readonly run: string;
  readonly tailBytes: number;
  readonly live: boolean;
}) => {
  const lines = [
    `output=$(mktemp /tmp/sbx-output-XXXXXXXX) || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
  ];
  if (live) {
    lines.push(
      "printed=0",
      "print_new() {",
      '  written=$(stat -c %s "$output")',
      `  if [ $((written - printed)) -gt ${tailBytes} ]; then printed=$((written - ${tailBytes})); fi`,
      '  tail -c "+$((printed + 1))" "$output" | head -c $((written - printed))',
      "  printed=$written",
      "}",
      // The shell gives a command in the background no stdin unless it is passed on.
      "exec 4<&0",
      `{ ${run}; } <&4 4<&- >"$output" 2>&1 &`,
      "command=$!",
      'while kill -0 "$command" 2>/dev/null; do print_new; sleep 1; done',
      'wait "$command"',
      "status=$?",
      "print_new",
    );
  } else {
    lines.push(`{ ${run}; } >"$output" 2>&1`, "status=$?", `tail -c ${tailBytes} "$output"`);
  }
  return [...lines, 'rm -f "$output"', 'exit "$status"'].join("\n");
};

const COMMAND_FILE_PREFIX = "/tmp/sbx-command-";

/** A script this old is from a server that died between its upload and its command. */
const STRAY_COMMAND_FILE_MINUTES = 10;

/**
 * For a provider with no stdin for a command: where to upload the script, and the command that
 * opens, deletes and runs it, so the script is on disk only until the command starts. Only the path
 * is an argument.
 */
export const commandFile = (script: string, timeout: Duration.Duration) => {
  const path = `${COMMAND_FILE_PREFIX}${Crypto.randomUUID()}`;
  const run = [
    `find /tmp -maxdepth 1 -type f -name 'sbx-command-*' -mmin +${STRAY_COMMAND_FILE_MINUTES} -delete 2>/dev/null`,
    // A provider's upload API sets no mode.
    `chmod 600 "$1" && exec 3<"$1" && rm -f "$1" || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
    `exec ${commandArguments(script, timeout).map(shellQuote).join(" ")} <&3 3<&-`,
  ].join("\n");
  return { path, command: `bash -c ${shellQuote(run)} sbx-command ${shellQuote(path)}` };
};

/** A remote cleanup after a failed or interrupted command, bounded so it can't hold the caller. */
export const cleanupCommand = <A, E, R>(cleanup: Effect.Effect<A, E, R>) =>
  cleanup.pipe(Effect.interruptible, Effect.timeout("5 seconds"), Effect.ignore);

export const REDACTED_MARKER = "[redacted]";

/** A shorter end of a secret that a cut-off output starts with still says too little to matter. */
const SHORTEST_REDACTED_END = 4;

/**
 * An output tail can begin in the middle of a secret, so that end is replaced too. Which secret it
 * is isn't known, so the longest end of any secret it starts with goes: a secret that merely ends
 * like that end's first characters must not leave the rest of it.
 */
export const redactOutput = (output: string, secrets: ReadonlyArray<string>) => {
  const longestFirst = secrets
    .filter((secret) => secret.length > 0)
    .toSorted((first, second) => second.length - first.length);
  let cutOffEnd = 0;
  for (const secret of longestFirst) {
    const shortest = Math.max(SHORTEST_REDACTED_END, cutOffEnd + 1);
    for (let length = secret.length - 1; length >= shortest; length -= 1) {
      if (output.startsWith(secret.slice(-length))) {
        cutOffEnd = length;
        break;
      }
    }
  }
  let redacted = output.slice(cutOffEnd);
  for (const secret of longestFirst) redacted = redacted.replaceAll(secret, REDACTED_MARKER);
  if (cutOffEnd === 0) return redacted;
  return REDACTED_MARKER + redacted;
};

export const commandSecretsOf = (input: {
  readonly env?: Readonly<Record<string, CommandEnvValue>> | undefined;
  readonly secrets?: ReadonlyArray<Redacted.Redacted> | undefined;
}) => [
  ...Object.values(input.env ?? {}).flatMap((value) => {
    if (typeof value === "string") return [];
    return [Redacted.value(value)];
  }),
  ...(input.secrets ?? []).map(Redacted.value),
];
