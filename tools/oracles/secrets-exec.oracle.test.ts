/**
 * This oracle owns what a provider sees and what sbx keeps when sbx runs a command in a sandbox:
 * `ProviderClient.exec` as `makeProviderClient` builds it, checked on the requests each provider's
 * API receives, on what the command saw in the VM, and on the `outputTail` exec answers. It owns
 * `apps/server/src/connection/provider/makeProviderClient.ts#makeProviderClient` and the redaction
 * in `apps/server/src/connection/provider/shell.ts`, through the real provider clients.
 *
 * ```ts
 * exec({ command, cwd: "it's", env: { TOKEN: Redacted.make("#S3CRET…"), PORT: "3000 …" }, secrets })
 * // → the provider's requests hold no env value and no secret, outside the script it carries
 * // → the command runs in `it's` with TOKEN and PORT exactly as given, and exec answers its exit code
 * // → outputTail: the end of what it printed, every secret in it replaced by "[redacted]"
 * ```
 *
 * The command printed `…xxxx#S3CRET-PASSWORD`, and exec keeps only the last 4000 characters of
 * what a command prints, so the kept part may begin at `SSWORD`. That end is still the secret: it
 * must not show. And a provider that cuts the output in bytes, in the VM, may begin it in the middle
 * of a character of the secret.
 *
 * Three parts decide what a caller sees. The script: `commandScript` puts the env, cwd and command
 * in one script that reaches the VM on stdin or in an uploaded file, so the provider's command line
 * holds only its length or a path. The tail: each provider keeps the end of the output its own way
 * (`tail -c` in the VM, a byte tail from its API, a string slice) before `outputTailOf` cuts it to
 * 4000 characters. The redaction: `makeProviderClient` replaces every secret env value and every
 * entry of `secrets` in that tail, and a cut-off end of 4 or more characters at its start.
 *
 * The laws, from `ProviderClient.exec`'s doc comment, `shell.ts` and AGENTS.md ("No secret is ever
 * in a command's arguments … replaced by `[redacted]` in the command's output before the output
 * reaches a journal or a log"):
 *
 * - arguments: for every exec, no env value and no secret appears in a request the provider
 *   receives, in plain text, percent-encoded or in base64, except in the script it carries for the
 *   VM (its stdin, or the file it uploads).
 * - script: for every exec, the command runs in `cwd` with each env variable set to exactly its
 *   value (quotes, `$`, backslashes, newlines and non-ASCII characters included), and exec answers
 *   the command's exit code.
 * - redacted tail: for every exec, `outputTail` is the last 4000 characters (UTF-16 code units, as
 *   `outputTailOf` counts) of what the command printed, with every occurrence of a secret replaced
 *   by `[redacted]` (a run of several may become several markers), and the cut-off end of a secret
 *   it starts with replaced too when it is 4 characters or longer.
 *
 * The model reads only the plan: the env, the secrets, and the pieces the command prints. It builds
 * the printed text, finds every occurrence of every secret in it, cuts the last 4000 characters and
 * replaces each covered run with one marker. The driver runs the real client against a fake of the
 * provider's API that runs what the provider would run in a VM on this machine (`secrets-vm.ts`),
 * so every `tail -c`, wrapper script and stream framing of the provider happens for real; the
 * command also writes what it saw to a file the fake reads back. Histories cover eight providers,
 * env values that are secret, plain, or plain with a secret inside, secrets inside secrets, every
 * working directory, outputs that start and end inside secrets, long commands that take a
 * provider's detached path, and output streamed in pieces of every size.
 *
 * Limits: secrets are drawn so that no two occurrences overlap without one containing the other
 * (each starts with a character of its own); what happens when two secrets overlap is not decided.
 * Plain text never contains `[`, so a marker in the output is always sbx's. Modal, Vercel and boxd
 * have no fake yet (Modal and boxd speak protobuf). A failed exec's message is not checked. The
 * login shell reads no profile in the fake VM, and no sandbox user exists, so `sudo` and `runuser`
 * only run what they are given.
 */
import { oracleProperty, type Observation } from "@tanstack/oracles";
import {
  checkArguments,
  checkRedactedTail,
  checkScript,
  type CoveredProvider,
  driver,
  execHistories,
  type ExecHistory,
  isAnswer,
  isRequests,
  model,
  printedText,
  PROVIDERS,
  resolve,
  TAIL,
} from "./secrets-exec-plan.ts";
import { MARKER } from "./secrets-model.ts";

// The histories.

const base: ExecHistory = {
  provider: "boat",
  secrets: [],
  env: [],
  cwd: -1,
  padding: 0,
  paddingAt: 0,
  output: [],
  exitCode: 0,
  chunkBytes: 65_536,
  long: false,
};

/**
 * A command whose kept output begins `piece` characters before the end of a secret env value, with
 * a secret inside it and a plain value printed after it, in a working directory with a quote in its
 * name: plain text after the secret pushes the cut back into it.
 */
const cutInside = (
  coveredProvider: CoveredProvider,
  piece: number,
  body: string,
  secrets: ReadonlyArray<string> = ["PASSWORD9"],
  inside = 0,
): ExecHistory => {
  const cutHistory: ExecHistory = {
    ...base,
    provider: coveredProvider,
    secrets: [...secrets],
    env: [
      { redacted: true, text: "unused text", body, inside },
      { redacted: false, text: "it's $home `x`\n", body: "UNUSEDBODY", inside: -1 },
    ],
    cwd: 2,
    paddingAt: 1,
    output: [
      { kind: "env", text: "", index: 0 },
      { kind: "text", text: " done", index: 0 },
      { kind: "env", text: "", index: 1 },
    ],
    exitCode: 3,
    chunkBytes: 3,
  };
  const cutPlan = resolve(cutHistory);
  const afterSecret = printedText(cutPlan).length - (cutPlan.env[0]?.value.length ?? 0);
  return { ...cutHistory, padding: TAIL - piece - afterSecret };
};

const constructed = [
  ...PROVIDERS.map((provider) => ({
    name: `the tail starts inside a secret on ${provider}`,
    enters: [
      `a command on ${provider}`,
      "the tail starts inside a secret",
      "the tail starts inside a secret with wide characters",
      "a secret inside a secret env value",
      "a working directory",
    ],
    build: (): ExecHistory => cutInside(provider, 11, "ABCDEFGHßßßß"),
  })),
  {
    // A longer secret ends with the first characters of the cut-off end, so it is checked first.
    name: "the tail starts inside a secret another one ends like",
    enters: ["a command on boat", "the tail starts inside a secret"],
    build: (): ExecHistory => cutInside("boat", 11, "QQQWWWWWWWW", ["MMMMMMMMMMQQQW"], -1),
  },
  {
    name: "the tail starts in a secret's last 3 characters",
    enters: ["a command on boat", "the tail starts in a secret's last 3 characters"],
    build: (): ExecHistory => cutInside("boat", 3, "ABCDEFGHJKLM"),
  },
  ...(["boat", "instabox"] as const).map((provider) => ({
    name: `a long command on ${provider}`,
    enters: [`a command on ${provider}`, "a long command"],
    build: (): ExecHistory => ({
      ...base,
      provider,
      secrets: ["QWERTY12"],
      env: [{ redacted: true, text: "unused text", body: "LONGRUN42", inside: -1 }],
      output: [
        { kind: "secret", text: "", index: 0 },
        { kind: "env", text: "", index: 0 },
      ],
      long: true,
    }),
  })),
];

const histories = {
  arbitrary: execHistories,
  states: [
    ...PROVIDERS.map((provider) => `a command on ${provider}`),
    "the tail starts inside a secret",
    "the tail starts in a secret's last 3 characters",
    "the tail starts inside a secret with wide characters",
    "a secret inside a secret env value",
    "a long command",
    "a working directory",
  ],
  runs: 15,
  fixedSeeds: [1],
  bases: 1,
  constructed,
};

const OWNS = [
  "apps/server/src/connection/provider/makeProviderClient.ts#makeProviderClient",
  "apps/server/src/connection/provider/shell.ts#redactOutput",
  "apps/server/src/connection/provider/shell.ts#commandSecretsOf",
  "apps/server/src/connection/provider/shell.ts#commandScript",
  "apps/server/src/connection/provider/shell.ts#commandArguments",
  "apps/server/src/connection/provider/shell.ts#commandFile",
] as const;

const corrupt = (
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  wrongValueOf: (value: unknown) => unknown,
) =>
  trace.map((observation) => {
    if (observation.checkpoint !== checkpoint) return observation;
    return { ...observation, value: wrongValueOf(observation.value) };
  });

// Redacted tail first: a change to the redaction is judged before the slower histories run.
oracleProperty({
  id: "secrets/redacted-tail",
  owns: [...OWNS],
  law: {
    statement:
      "For every exec, outputTail is the last 4000 characters of what the command printed with every occurrence of a secret (each secret env value and each of secrets) replaced by [redacted], and the cut-off end of a secret it starts with replaced too when it is 4 characters or longer.",
    authority:
      "ProviderClient.ts exec doc (every secret env value and each of secrets is redacted from outputTail; how a command ended: the last part of its output) and OUTPUT_TAIL_CHARACTERS; shell.ts redactOutput (an output tail can begin in the middle of a secret, so that end is replaced too; a shorter end than 4 says too little to matter); AGENTS.md, Connection (replaced by [redacted] before the output reaches a journal or a log).",
    limits:
      "No two secrets overlap unless one contains the other. Plain text holds no '['. Modal, Vercel and boxd are not driven.",
  },
  histories,
  resolve,
  model: (execPlan) => model(execPlan),
  reached: (_execPlan, _trace, expected) => expected.states,
  driver,
  check: (_execPlan, observations, expected) => checkRedactedTail(observations, expected),
  calibrations: [
    {
      name: "a secret left in the output",
      law: "redacted tail",
      history: { constructed: "the tail starts inside a secret on daytona" },
      corrupt: (trace) =>
        corrupt(trace, "answer", (value) => {
          if (!isAnswer(value)) return value;
          return { ...value, outputTail: value.outputTail.replace(MARKER, "#PASSWORD9") };
        }),
    },
  ],
});

oracleProperty({
  id: "secrets/arguments",
  owns: [...OWNS],
  law: {
    statement:
      "For every exec, no env value and no secret appears in a request the provider receives (its URL, headers or body), in plain text, percent-encoded or in base64, except in the script it carries for the VM: its stdin, or the file it uploads.",
    authority:
      "ProviderClient.ts exec doc (the script, with env, reaches the VM on stdin or in a file the command deletes, never in the provider's arguments); shell.ts commandArguments (only the script's length is an argument) and commandFile (only the path is an argument); AGENTS.md, Connection (no secret is ever in a command's arguments).",
    limits:
      "Env values and secrets are at least 8 characters long, so none matches the protocol's own text by chance. Modal, Vercel and boxd are not driven.",
  },
  histories,
  resolve,
  model: (execPlan) => model(execPlan),
  reached: (_execPlan, _trace, expected) => expected.states,
  driver,
  check: (_execPlan, observations, expected) => checkArguments(observations, expected),
  calibrations: [
    {
      name: "a secret in the URL",
      law: "arguments",
      history: { constructed: "the tail starts inside a secret on e2b" },
      corrupt: (trace) =>
        corrupt(trace, "requests", (value) => {
          if (!isRequests(value)) return value;
          return value.map((seenRequest) => ({
            ...seenRequest,
            headers: { ...seenRequest.headers, "x-leak": "#PASSWORD9" },
          }));
        }),
    },
  ],
});

oracleProperty({
  id: "secrets/script",
  owns: [...OWNS],
  law: {
    statement:
      "For every exec, the command runs in cwd (when one is given) with each env variable set to exactly its value, whatever characters it holds, and exec answers the command's exit code.",
    authority:
      "shell.ts commandScript (the environment exported, then the command in cwd; every provider runs the same script); ProviderClient.ts exec doc (a command that exits non-zero succeeds with its exit code).",
    limits:
      "Values hold no NUL character, which no shell variable can hold. Without a cwd the command may start anywhere.",
  },
  histories,
  resolve,
  model: (execPlan) => model(execPlan),
  reached: (_execPlan, _trace, expected) => expected.states,
  driver,
  check: (_execPlan, observations, expected) => checkScript(observations, expected),
  calibrations: [
    {
      name: "a value with its quote dropped",
      law: "script",
      history: { constructed: "the tail starts inside a secret on boat" },
      corrupt: (trace) =>
        corrupt(trace, "seen", (value) => {
          if (!Array.isArray(value)) return value;
          return value.map((entry) => String(entry).replace("'", ""));
        }),
    },
  ],
});
