/**
 * This oracle owns the shell side of keeping secrets out of what a provider sees and what sbx keeps,
 * as every provider client shares it: the command line that runs a script
 * (`commandArguments`, `commandFile`), that a script cut short runs nothing, and the redaction of an
 * output (`redactOutput` over `commandSecretsOf`). It owns those functions of
 * `apps/server/src/connection/provider/shell.ts`.
 *
 * ```ts
 * commandArguments(script, timeout) // → the same for every script of the same byte length
 * commandFile(script, timeout).command // → the same but for its path, a fresh /tmp/sbx-command-<uuid>
 * bash(commandArguments(script, timeout)) with all but the last byte on stdin // → exit 125, ran nothing
 * redactOutput("WORDxyz #TOKEN", commandSecretsOf({ env: { T: Redacted.make("#TOKEN") }, secrets: ["PASSWORD"] }))
 * // → "[redacted]xyz [redacted]": each secret, and the cut-off end of one, replaced
 * ```
 *
 * A provider keeps a command's arguments (in its process list, its command history), so a script's
 * secrets must not be one of them, in any encoding: what may an argument depend on? Only the
 * script's byte length, which `read -N` needs, or the path of the file it was uploaded to. And the
 * VM must not run a script that arrived cut short: half of an `export` line can run a command made of
 * a secret's characters.
 *
 * The redaction sees only the kept tail. Each occurrence of a secret is replaced, and so is the
 * start of the tail when it is the cut-off end of a secret, 4 characters or longer. Which secret
 * that end belongs to isn't known, so a longer secret that merely ends like the first characters of
 * that end must not take its place: the whole end goes.
 *
 * The laws:
 *
 * - length only: for every two scripts of the same byte length and every timeout,
 *   `commandArguments` gives the same arguments, and `commandFile` the same command but for its
 *   path, which is `/tmp/sbx-command-` and a fresh UUID. Source: shell.ts ("Only the script's
 *   length is an argument", "Only the path is an argument").
 * - cut short: for every script and every number of bytes missing from its end, the VM runs
 *   nothing and exits 125, on stdin and from an uploaded file; with every byte it runs it, in the
 *   working directory it was given. Source:
 *   shell.ts ("A script cut short exits with this, having run nothing").
 * - redacted output: for every output tail and every env and secrets, `redactOutput(tail,
 *   commandSecretsOf({ env, secrets }))` is the tail with every occurrence of a secret env value or
 *   of an entry of `secrets` replaced by `[redacted]`, plain env values left as they are, and a
 *   cut-off end of a secret at its start replaced when it is 4 characters or longer. Source:
 *   ProviderClient.ts exec doc, shell.ts redactOutput, AGENTS.md, Connection.
 *
 * The model of the first law is the relation between two runs; of the second, whether every byte
 * arrived; of the third, `secrets-model.ts`: the occurrences of the secrets found in the whole
 * printed text, the cut, and one marker per covered run. Histories for the redaction draw secrets
 * from three letters, so secrets that share characters, end like one another, or contain one
 * another are common; each secret starts with a character of its own, so none overlaps another. The
 * cut-short histories run the real bash on this machine (`secrets-vm.ts`).
 *
 * Limits: two secrets that overlap without one containing the other are not drawn; what should
 * show then is not decided. Plain text holds no `[`. A script with a NUL byte is not drawn: no shell
 * variable holds one.
 */
import {
  commandArguments,
  commandFile,
  commandScript,
  commandSecretsOf,
  redactOutput,
} from "@sbx/server/connection/provider/shell";
import { differs, oracleProperty, pass, type Observation, violation } from "@tanstack/oracles";
import * as Duration from "effect/Duration";
import * as Redacted from "effect/Redacted";
import * as fc from "fast-check";

import { collapsed, type RedactedTails, redactedTailsOf } from "./secrets-model.ts";
import {
  newDumpPath,
  readDump,
  runArgv,
  runCommandLine,
  stableText,
  WORKING_DIRECTORIES,
  writeVmFile,
} from "./secrets-vm.ts";

const OWNS = [
  "apps/server/src/connection/provider/shell.ts#commandArguments",
  "apps/server/src/connection/provider/shell.ts#commandFile",
  "apps/server/src/connection/provider/shell.ts#commandScript",
  "apps/server/src/connection/provider/shell.ts#redactOutput",
  "apps/server/src/connection/provider/shell.ts#commandSecretsOf",
] as const;

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const corrupt = (
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  wrongValueOf: (value: unknown) => unknown,
) =>
  trace.map((observation) => {
    if (observation.checkpoint !== checkpoint) return observation;
    return { ...observation, value: wrongValueOf(observation.value) };
  });

// Length only.

const anyText = fc.string({ unit: "binary", maxLength: 40 });

const lengthHistories = fc.record({
  first: anyText,
  second: anyText,
  timeoutSeconds: fc.integer({ min: 0, max: 7_200 }),
});
type LengthHistory = typeof lengthHistories extends fc.Arbitrary<infer History> ? History : never;

/** Two scripts of one byte length: the second cut or padded, a character at a time, to the first's. */
const sameLength = (lengthHistory: LengthHistory) => {
  const length = Buffer.byteLength(lengthHistory.first);
  let second = "";
  for (const character of lengthHistory.second) {
    if (Buffer.byteLength(second + character) > length) break;
    second += character;
  }
  return {
    first: lengthHistory.first,
    second: second + "x".repeat(length - Buffer.byteLength(second)),
    timeout: Duration.seconds(lengthHistory.timeoutSeconds),
  };
};
type LengthPlan = ReturnType<typeof sameLength>;

const COMMAND_FILE_PATH =
  /^\/tmp\/sbx-command-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

oracleProperty({
  id: "secrets/length-only",
  owns: [...OWNS],
  law: {
    statement:
      "For every two scripts of the same byte length and every timeout, commandArguments gives the same arguments, and commandFile the same command but for its path, which is /tmp/sbx-command- and a fresh UUID.",
    authority:
      "shell.ts commandArguments (only the script's length is an argument) and commandFile (only the path is an argument); AGENTS.md, Connection (no secret is ever in a command's arguments).",
    limits: "Scripts are compared in pairs; scripts of different lengths may differ in the length.",
  },
  histories: {
    arbitrary: lengthHistories,
    states: ["two different scripts"],
    runs: 100,
    fixedSeeds: [1],
    constructed: [
      {
        name: "a secret against filler",
        enters: ["two different scripts"],
        build: (): LengthHistory => ({
          first: "export T='s3cr3t'",
          second: "",
          timeoutSeconds: 60,
        }),
      },
    ],
  },
  resolve: sameLength,
  model: () => ({ same: true }),
  reached: (lengthPlan) => {
    if (lengthPlan.first === lengthPlan.second) return [];
    return ["two different scripts"];
  },
  driver: (lengthPlan: LengthPlan, observe) => {
    try {
      observeLengths(lengthPlan, observe);
    } catch (error) {
      observe("arguments", `threw: ${String(error)}`);
    }
  },
  check: (_lengthPlan, observations) => checkLengths(observations),
  calibrations: [
    {
      name: "a script's text in the arguments",
      law: "length only",
      history: { constructed: "a secret against filler" },
      corrupt: (trace) =>
        corrupt(trace, "arguments", (value) => {
          const [first, second] = arrayOf(value);
          return [first, [...arrayOf(second), "s3cr3t"]];
        }),
    },
  ],
});

function observeLengths(
  lengthPlan: LengthPlan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const firstFile = commandFile(lengthPlan.first, lengthPlan.timeout);
  const secondFile = commandFile(lengthPlan.second, lengthPlan.timeout);
  observe("arguments", [
    commandArguments(lengthPlan.first, lengthPlan.timeout),
    commandArguments(lengthPlan.second, lengthPlan.timeout),
  ]);
  // A path is random, so what is observed is whether each is a fresh, well-formed one.
  observe("fresh paths", [
    COMMAND_FILE_PATH.test(firstFile.path),
    COMMAND_FILE_PATH.test(secondFile.path),
    firstFile.path !== secondFile.path,
  ]);
  observe("commands", [
    firstFile.command.replaceAll(firstFile.path, "<path>"),
    secondFile.command.replaceAll(secondFile.path, "<path>"),
  ]);
}

function checkLengths(observations: ReadonlyArray<Observation>) {
  const [firstArguments, secondArguments] = arrayOf(observed(observations, "arguments"));
  const argumentsDiffer = differs("arguments", "length only", secondArguments, firstArguments);
  if (argumentsDiffer !== undefined) return argumentsDiffer;
  const [firstCommand, secondCommand] = arrayOf(observed(observations, "commands"));
  const commandsDiffer = differs("command", "length only", secondCommand, firstCommand);
  if (commandsDiffer !== undefined) return commandsDiffer;
  return (
    differs("fresh paths", "length only", observed(observations, "fresh paths"), [
      true,
      true,
      true,
    ]) ?? pass
  );
}

const arrayOf = (value: unknown): ReadonlyArray<unknown> => {
  if (Array.isArray(value)) return value;
  return [];
};

// Cut short.

const scriptHistories = fc.record({
  value: fc.string({ unit: fc.constantFrom(...Array.from("ab'\"$\\`\n Äß🔑")), maxLength: 12 }),
  missing: fc.oneof(
    fc.constant(0),
    fc.integer({ min: 1, max: 3 }),
    fc.integer({ min: 1, max: 200 }),
  ),
  /** Cut the script inside the value instead, this many bytes into it. */
  inValue: fc.boolean(),
  uploaded: fc.boolean(),
  /** One of the VM's working directories to run in, or none. */
  cwd: fc.integer({ min: -1, max: WORKING_DIRECTORIES.length - 1 }),
});
type ScriptHistory = typeof scriptHistories extends fc.Arbitrary<infer History> ? History : never;

/** A script that leaves a mark when it runs: the mark's path is fresh for each history. */
const scriptPlanOf = (scriptHistory: ScriptHistory) => ({
  ...scriptHistory,
  cwd: WORKING_DIRECTORIES[scriptHistory.cwd],
  mark: newDumpPath(),
});
type ScriptPlan = ReturnType<typeof scriptPlanOf>;

/** The bytes of the script that arrive: all but `missing` from its end, or up to a point in the value. */
const arrivedOf = (scriptPlan: ScriptPlan, script: string) => {
  const bytes = Buffer.from(script);
  const valueStart = Buffer.byteLength(
    script.slice(0, script.indexOf("export V='") + "export V='".length),
  );
  if (!scriptPlan.inValue)
    return {
      bytes: bytes.subarray(0, Math.max(0, bytes.length - scriptPlan.missing)),
      inWideCharacter: false,
    };
  const valueBytes = Buffer.from(scriptPlan.value);
  const intoValue = scriptPlan.missing % (valueBytes.length + 1);
  const next = valueBytes[intoValue] ?? 0;
  return {
    bytes: bytes.subarray(0, valueStart + intoValue),
    inWideCharacter: next >= 0x80 && next < 0xc0,
  };
};

const scriptDriver = (
  scriptPlan: ScriptPlan,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const timeout = Duration.seconds(10);
  try {
    const script = commandScript({
      command: `printf '%s\\0%s' "$V" "$PWD" > '${scriptPlan.mark}'`,
      cwd: scriptPlan.cwd,
      env: { V: Redacted.make(scriptPlan.value) },
    });
    const arrived = arrivedOf(scriptPlan, script);
    observe("cut in a wide character", arrived.inWideCharacter);
    if (scriptPlan.uploaded) {
      const { path, command } = commandFile(script, timeout);
      writeVmFile(path, arrived.bytes);
      observe("exit code", runCommandLine(command).exitCode);
    } else {
      observe("exit code", runArgv(commandArguments(script, timeout), arrived.bytes).exitCode);
    }
  } catch (error) {
    observe("exit code", `threw: ${String(error)}`);
  }
  const mark = readDump(scriptPlan.mark);
  if (mark === null) {
    observe("mark", null);
    return;
  }
  const [value, workingDirectory] = mark.toString("utf8").split("\0");
  observe("mark", value ?? null);
  observe("working directory", stableText(workingDirectory ?? ""));
};

oracleProperty({
  id: "secrets/cut-short",
  owns: [...OWNS],
  law: {
    statement:
      "For every script and every number of bytes missing from its end, the VM runs nothing and exits 125, whether the script comes on stdin or from an uploaded file; with every byte it runs the script, in the working directory it was given.",
    authority:
      "shell.ts commandArguments (a login shell that reads exactly the script's bytes from stdin, so a script cut short runs nothing) and INCOMPLETE_SCRIPT_EXIT_CODE (a script cut short exits with this, having run nothing); commandFile (the command opens, deletes and runs the uploaded file).",
    limits: "The VM is this machine's bash; a provider's own shell is not run.",
  },
  histories: {
    arbitrary: scriptHistories,
    states: [
      "a script cut short",
      "a whole script",
      "a script cut short in a wide character",
      "a whole script in a working directory",
    ],
    runs: 30,
    fixedSeeds: [1],
    bases: 1,
    constructed: [
      {
        name: "the last byte missing, uploaded",
        enters: ["a script cut short"],
        build: (): ScriptHistory => ({
          value: "a'b",
          missing: 1,
          inValue: false,
          uploaded: true,
          cwd: 2,
        }),
      },
      {
        name: "a whole script on stdin",
        enters: ["a whole script"],
        build: (): ScriptHistory => ({
          value: "$a \\ `b`",
          missing: 0,
          inValue: false,
          uploaded: false,
          cwd: -1,
        }),
      },
      {
        name: "a whole script uploaded, run in a directory with quotes",
        enters: ["a whole script", "a whole script in a working directory"],
        build: (): ScriptHistory => ({
          value: "Äß 🔑",
          missing: 0,
          inValue: false,
          uploaded: true,
          cwd: 3,
        }),
      },
      {
        // Two of the key's four bytes arrive.
        name: "a key cut in half",
        enters: ["a script cut short", "a script cut short in a wide character"],
        build: (): ScriptHistory => ({
          value: "🔑",
          missing: 2,
          inValue: true,
          uploaded: false,
          cwd: 4,
        }),
      },
    ],
  },
  resolve: scriptPlanOf,
  // Whatever the script's length, cutting into its value or off its end leaves it incomplete.
  model: (scriptPlan) => ({
    runs: !scriptPlan.inValue && scriptPlan.missing === 0,
    value: scriptPlan.value,
    workingDirectory: stableText(scriptPlan.cwd ?? ""),
  }),
  reached: (scriptPlan, trace) => {
    if (!scriptPlan.inValue && scriptPlan.missing === 0) {
      if (scriptPlan.cwd === undefined) return ["a whole script"];
      return ["a whole script", "a whole script in a working directory"];
    }
    if (observed(trace, "cut in a wide character") === true)
      return ["a script cut short", "a script cut short in a wide character"];
    return ["a script cut short"];
  },
  driver: scriptDriver,
  check: (_scriptPlan, observations, expected) => {
    const mark = observed(observations, "mark");
    const exitCode = observed(observations, "exit code");
    if (!expected.runs)
      return (
        differs("exit code", "cut short", exitCode, 125) ??
        differs("mark", "cut short", mark, null) ??
        pass
      );
    const ran =
      differs("exit code", "cut short", exitCode, 0) ??
      differs("mark", "cut short", mark, expected.value);
    if (ran !== undefined) return ran;
    // Where no directory is given, the script runs where the provider starts it.
    if (expected.workingDirectory === "") return pass;
    return (
      differs(
        "working directory",
        "cut short",
        observed(observations, "working directory"),
        expected.workingDirectory,
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "a cut script that ran",
      law: "cut short",
      history: { constructed: "the last byte missing, uploaded" },
      corrupt: (trace) => corrupt(trace, "mark", () => "a'"),
    },
  ],
});

// Redacted output.

/** Plain output: never `[`, and none of a secret's characters. */
const PLAIN_CHARACTERS = Array.from("xyz .\n");
/** Three letters, so that secrets share characters and end like one another. */
const SECRET_CHARACTERS = Array.from("ABß");
const SECRET_STARTS = ["#", "%", "@", "&"] as const;
const REDACTED_ENV_STARTS = ["Ä", "Ö"] as const;

const redactionHistories = fc.record({
  secrets: fc.array(
    fc.string({ unit: fc.constantFrom(...SECRET_CHARACTERS), minLength: 0, maxLength: 10 }),
    {
      maxLength: 4,
    },
  ),
  env: fc.array(
    fc.record({
      redacted: fc.boolean(),
      body: fc.string({ unit: fc.constantFrom(...SECRET_CHARACTERS), maxLength: 10 }),
      text: fc.string({ unit: fc.constantFrom(...PLAIN_CHARACTERS), minLength: 1, maxLength: 6 }),
      inside: fc.integer({ min: -1, max: 3 }),
    }),
    { maxLength: 2 },
  ),
  printed: fc.array(
    fc.record({
      kind: fc.constantFrom("text", "env", "secret"),
      text: fc.string({ unit: fc.constantFrom(...PLAIN_CHARACTERS), maxLength: 6 }),
      index: fc.integer({ min: 0, max: 3 }),
    }),
    { maxLength: 8 },
  ),
  /** Where the tail starts, as a share of the printed text. */
  cut: fc.integer({ min: 0, max: 100 }),
  /** An empty secret among them, which matches nothing. */
  emptySecret: fc.boolean(),
});
type RedactionHistory =
  typeof redactionHistories extends fc.Arbitrary<infer History> ? History : never;

type RedactionPlan = {
  readonly secrets: ReadonlyArray<string>;
  readonly env: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly redacted: boolean;
  }>;
  readonly text: string;
  readonly cut: number;
};

/** A secret's first character is its own, so no two secrets can overlap in the text. */
const redactionPlanOf = (redactionHistory: RedactionHistory): RedactionPlan => {
  const secrets = redactionHistory.secrets.map(
    (body, index) => `${SECRET_STARTS[index] ?? ""}${body}`,
  );
  const env = redactionHistory.env.map((entry, index) => {
    const inside = secrets[entry.inside] ?? "";
    if (entry.redacted)
      return {
        name: `V${index}`,
        value: `${REDACTED_ENV_STARTS[index] ?? ""}${entry.body}${inside}`,
        redacted: true,
      };
    return { name: `V${index}`, value: `${entry.text}${inside}`, redacted: false };
  });
  const text = redactionHistory.printed
    .map((piece) => {
      if (piece.kind === "text") return piece.text;
      if (piece.kind === "env") return env[piece.index % Math.max(1, env.length)]?.value ?? "";
      return secrets[piece.index % Math.max(1, secrets.length)] ?? "";
    })
    .join("");
  if (redactionHistory.emptySecret) secrets.push("");
  return {
    secrets,
    env,
    text,
    cut: Math.floor((text.length * redactionHistory.cut) / 100),
  };
};

const redactionModel = (redactionPlan: RedactionPlan) =>
  redactedTailsOf(
    redactionPlan.text,
    [
      ...redactionPlan.env.filter((entry) => entry.redacted).map((entry) => entry.value),
      ...redactionPlan.secrets,
    ],
    redactionPlan.cut,
  );

oracleProperty({
  id: "secrets/redacted-output",
  owns: [...OWNS],
  law: {
    statement:
      "For every output tail and every env and secrets, redactOutput(tail, commandSecretsOf({ env, secrets })) is the tail with every occurrence of a secret env value or of an entry of secrets replaced by [redacted] (a run of several may become several markers), plain env values left as they are, and the cut-off end of a secret it starts with replaced too when it is 4 characters or longer.",
    authority:
      "ProviderClient.ts exec doc (every secret env value and each of secrets is redacted from outputTail); shell.ts CommandEnvValue (a secret one is redacted from the command's output) and redactOutput (an output tail can begin in the middle of a secret, so that end is replaced too; a shorter end than 4 says too little to matter); AGENTS.md, Connection.",
    limits:
      "No two secrets overlap unless one contains the other. Plain text holds no '['. An empty secret, which matches nothing, is drawn only beside the others.",
  },
  histories: {
    arbitrary: redactionHistories,
    states: [
      "the tail starts inside a secret",
      "the tail starts in a secret's last 3 characters",
      "another secret ends like the cut-off end",
      "a secret inside a secret env value",
      "a plain env value printed",
      "an empty secret",
    ],
    runs: 400,
    fixedSeeds: [1],
    constructed: [
      {
        name: "a cut-off end",
        enters: ["the tail starts inside a secret"],
        build: (): RedactionHistory => ({
          secrets: ["ABABAB"],
          env: [],
          printed: [
            { kind: "secret", text: "", index: 0 },
            { kind: "text", text: "x y", index: 0 },
          ],
          cut: 20,
          emptySecret: false,
        }),
      },
      {
        name: "a short cut-off end",
        enters: ["the tail starts in a secret's last 3 characters"],
        build: (): RedactionHistory => ({
          secrets: ["ABABAB"],
          env: [],
          printed: [
            { kind: "secret", text: "", index: 0 },
            { kind: "text", text: "xyzxyz", index: 0 },
          ],
          cut: 34,
          emptySecret: false,
        }),
      },
      {
        // The tail starts `AAABBBBBBB x`, the end of `#AAABBBBBBB`; a secret env value as long,
        // checked first, ends `AAAB`.
        name: "another secret ends like the cut-off end",
        enters: ["the tail starts inside a secret", "another secret ends like the cut-off end"],
        build: (): RedactionHistory => ({
          secrets: ["AAABBBBBBB"],
          env: [{ redacted: true, body: "ßßßßßßAAAB", text: "x", inside: -1 }],
          printed: [
            { kind: "secret", text: "", index: 0 },
            { kind: "text", text: " x", index: 0 },
          ],
          cut: 8,
          emptySecret: false,
        }),
      },
      {
        // The tail starts `BBBBBB x`, the end of `#ABBBBBB`; a shorter secret, checked after it,
        // ends like its first 5 characters and must not shorten what goes.
        name: "a shorter secret ends like less of the cut-off end",
        enters: ["the tail starts inside a secret", "another secret ends like the cut-off end"],
        build: (): RedactionHistory => ({
          secrets: ["ABBBBBB", "BBBBB"],
          env: [],
          printed: [
            { kind: "secret", text: "", index: 0 },
            { kind: "text", text: " x", index: 0 },
          ],
          cut: 20,
          emptySecret: false,
        }),
      },
      {
        name: "a password inside a secret URL, and a plain value",
        enters: [
          "a secret inside a secret env value",
          "a plain env value printed",
          "an empty secret",
        ],
        build: (): RedactionHistory => ({
          secrets: ["BABA"],
          env: [
            { redacted: true, body: "ßß", text: "x", inside: 0 },
            { redacted: false, body: "", text: "yy", inside: -1 },
          ],
          printed: [
            { kind: "env", text: "", index: 0 },
            { kind: "text", text: " ", index: 0 },
            { kind: "env", text: "", index: 1 },
            { kind: "secret", text: "", index: 0 },
          ],
          cut: 0,
          emptySecret: true,
        }),
      },
    ],
  },
  resolve: redactionPlanOf,
  model: (redactionPlan) => redactionModel(redactionPlan),
  reached: (redactionPlan, _trace, redactedTails: RedactedTails) => {
    const states: Array<string> = [];
    if (redactedTails.cutOffEnd >= 4) states.push("the tail starts inside a secret");
    if (redactedTails.cutOffEnd > 0 && redactedTails.cutOffEnd < 4)
      states.push("the tail starts in a secret's last 3 characters");
    const cutOff = redactionPlan.text.slice(
      redactionPlan.cut,
      redactionPlan.cut + redactedTails.cutOffEnd,
    );
    const allSecrets = [
      ...redactionPlan.env.filter((entry) => entry.redacted).map((entry) => entry.value),
      ...redactionPlan.secrets,
    ];
    const endsLikeTheCutOff = (secret: string) =>
      Array.from({ length: Math.max(0, cutOff.length - 4) }, (_, index) =>
        cutOff.slice(0, index + 4),
      ).some((start) => secret.endsWith(start));
    if (allSecrets.some(endsLikeTheCutOff)) states.push("another secret ends like the cut-off end");
    if (
      redactionPlan.env.some(
        (entry) =>
          entry.redacted && redactionPlan.secrets.some((secret) => entry.value.includes(secret)),
      )
    )
      states.push("a secret inside a secret env value");
    if (
      redactionPlan.env.some((entry) => !entry.redacted && redactionPlan.text.includes(entry.value))
    )
      states.push("a plain env value printed");
    if (redactionPlan.secrets.includes("")) states.push("an empty secret");
    return states;
  },
  driver: (redactionPlan: RedactionPlan, observe) => {
    const env = Object.fromEntries(
      redactionPlan.env.map((entry) => {
        if (entry.redacted) return [entry.name, Redacted.make(entry.value)];
        return [entry.name, entry.value];
      }),
    );
    const secrets = redactionPlan.secrets.map((secret) => Redacted.make(secret));
    try {
      observe(
        "redacted",
        redactOutput(
          redactionPlan.text.slice(redactionPlan.cut),
          commandSecretsOf({ env, secrets }),
        ),
      );
    } catch (error) {
      observe("redacted", `threw: ${String(error)}`);
    }
  },
  check: (_redactionPlan, observations, expected) => {
    const redacted = collapsed(String(observed(observations, "redacted")));
    if (redacted === expected.hidden || redacted === expected.shown) return pass;
    return violation(
      "redacted",
      "the output is not the tail with its secrets replaced",
      "redacted output",
      {
        actual: redacted,
        expected: expected.hidden,
      },
    );
  },
  calibrations: [
    {
      name: "a plain value redacted",
      law: "redacted output",
      history: { constructed: "a password inside a secret URL, and a plain value" },
      corrupt: (trace) =>
        corrupt(trace, "redacted", (value) => String(value).replace("yy", "[redacted]")),
    },
  ],
});
