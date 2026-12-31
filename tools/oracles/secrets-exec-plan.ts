import { type Observation, differs, pass, violation } from "@tanstack/oracles";
import * as Duration from "effect/Duration";
import * as Redacted from "effect/Redacted";
import * as fc from "fast-check";

import { type ExecRun, runExec, type SeenRequest } from "./run-exec.ts";
import { collapsed, type RedactedTails, redactedTailsOf } from "./secrets-model.ts";
import { newDumpPath, readDump, stableText, WORKING_DIRECTORIES } from "./secrets-vm.ts";

/**
 * The exec oracle's histories, model, driver and checks, apart from the oracle file so a probe can
 * use them too. It registers no tests.
 */

export const PROVIDERS = [
  "e2b",
  "boat",
  "daytona",
  "instabox",
  "superserve",
  "sailboxes",
  "beam",
  "sprites",
] as const;
export type CoveredProvider = (typeof PROVIDERS)[number];

/** What a command prints besides secrets: never `[`, so `[redacted]` can't come from it. */
const PLAIN_CHARACTERS = Array.from("abcdefghijklmnopqrstuvwxyz .,\n'\"$\\`");
/** What a secret is made of after its first character: none of the plain ones, some of them wide. */
const SECRET_CHARACTERS = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ßॐ😀");
/** Each secret's first character, its own: an occurrence of a secret starts only where it was printed. */
const SECRET_STARTS = ["#", "%", "@"] as const;
const REDACTED_ENV_STARTS = ["Ä", "Ö", "Ü", "🔑"] as const;
const ENV_NAMES = ["TOKEN", "DATABASE_URL", "PORT", "_x1"] as const;

export const TAIL = 4000;

const plainText = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...PLAIN_CHARACTERS), minLength, maxLength });
const secretBody = fc.string({
  unit: fc.constantFrom(...SECRET_CHARACTERS),
  minLength: 7,
  maxLength: 16,
});

const envEntry = fc.record({
  redacted: fc.boolean(),
  /** A plain value's text, or the secret value's own characters after its first. */
  text: plainText(8, 16),
  body: secretBody,
  /** The secret inside the value (a password in a URL), as an index into `secrets`, or -1. */
  inside: fc.integer({ min: -1, max: 2 }),
});

const printed = fc.record({
  kind: fc.constantFrom("text", "env", "secret"),
  text: plainText(0, 12),
  index: fc.integer({ min: 0, max: 3 }),
});

export const execHistories = fc.record({
  provider: fc.constantFrom(...PROVIDERS),
  secrets: fc.array(secretBody, { maxLength: 3 }),
  env: fc.array(envEntry, { maxLength: 4 }),
  cwd: fc.integer({ min: -1, max: WORKING_DIRECTORIES.length - 1 }),
  /** Plain text printed among the rest, long enough to push the cut back into what came before. */
  padding: fc.oneof(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 3_900, max: 4_100 })),
  paddingAt: fc.integer({ min: 0, max: 10 }),
  output: fc.array(printed, { maxLength: 10 }),
  exitCode: fc.constantFrom(0, 1, 3, 125, 255),
  chunkBytes: fc.oneof(fc.integer({ min: 1, max: 9 }), fc.constant(65_536)),
  long: fc.boolean(),
});
export type ExecHistory =
  typeof execHistories extends fc.Arbitrary<infer History> ? History : never;

type PlannedEnv = {
  readonly name: string;
  readonly value: string;
  readonly redacted: boolean;
};

export type ExecPlan = {
  readonly provider: CoveredProvider;
  readonly secrets: ReadonlyArray<string>;
  readonly env: ReadonlyArray<PlannedEnv>;
  readonly cwd: string | null;
  /** What the command prints, piece by piece: plain text, an env value, or a secret. */
  readonly printed: ReadonlyArray<
    { readonly text: string } | { readonly env: number } | { readonly secret: number }
  >;
  readonly exitCode: number;
  readonly chunkBytes: number;
  readonly timeoutSeconds: number;
  readonly history: ExecHistory;
};

/** A long command outlasts a provider's single call (Boat's 5 minutes, Instabox's 4). */
const timeoutSecondsOf = (execHistory: ExecHistory) => {
  if (execHistory.long) return 400;
  return 10;
};

/** A secret's first character is its own, so no two secrets can overlap in the output. */
export const resolve = (execHistory: ExecHistory): ExecPlan => {
  const secrets = execHistory.secrets.map((body, index) => `${SECRET_STARTS[index] ?? ""}${body}`);
  const env = execHistory.env.map((entry, index): PlannedEnv => {
    const inside = secrets[entry.inside] ?? "";
    if (entry.redacted)
      return {
        name: ENV_NAMES[index] ?? "",
        value: `${REDACTED_ENV_STARTS[index] ?? ""}${entry.body}${inside}`,
        redacted: true,
      };
    return { name: ENV_NAMES[index] ?? "", value: `${entry.text}${inside}`, redacted: false };
  });
  const pieces: Array<ExecPlan["printed"][number]> = [];
  for (const [index, piece] of execHistory.output.entries()) {
    if (index === execHistory.paddingAt) pieces.push({ text: "x".repeat(execHistory.padding) });
    if (piece.kind === "text") pieces.push({ text: piece.text });
    else if (piece.kind === "env" && env.length > 0) pieces.push({ env: piece.index % env.length });
    else if (piece.kind === "secret" && secrets.length > 0)
      pieces.push({ secret: piece.index % secrets.length });
  }
  if (execHistory.paddingAt >= execHistory.output.length)
    pieces.push({ text: "x".repeat(execHistory.padding) });
  return {
    provider: execHistory.provider,
    secrets,
    env,
    cwd: WORKING_DIRECTORIES[execHistory.cwd] ?? null,
    printed: pieces,
    exitCode: execHistory.exitCode,
    chunkBytes: execHistory.chunkBytes,
    timeoutSeconds: timeoutSecondsOf(execHistory),
    history: execHistory,
  };
};

// The model: what the command printed, and what exec owes back.

export const printedText = (execPlan: ExecPlan) =>
  execPlan.printed
    .map((piece) => {
      if ("text" in piece) return piece.text;
      if ("env" in piece) return execPlan.env[piece.env]?.value ?? "";
      return execPlan.secrets[piece.secret] ?? "";
    })
    .join("");

/** Every value exec is told is secret: each secret env value, and each of `secrets`. */
const secretsOf = (execPlan: ExecPlan) => [
  ...execPlan.env.filter((entry) => entry.redacted).map((entry) => entry.value),
  ...execPlan.secrets,
];

export type Expected = {
  readonly exitCode: number;
  readonly seen: ReadonlyArray<string>;
  readonly cwd: string | null;
  readonly tails: RedactedTails;
  /** Every env value and secret, none of which may reach the provider outside the script. */
  readonly needles: ReadonlyArray<string>;
  readonly states: ReadonlyArray<string>;
};

const stableCwdOf = (execPlan: ExecPlan) => {
  if (execPlan.cwd === null) return null;
  return stableText(execPlan.cwd);
};

export const model = (execPlan: ExecPlan): Expected => {
  const text = printedText(execPlan);
  const secrets = secretsOf(execPlan);
  const tails = redactedTailsOf(text, secrets, Math.max(0, text.length - TAIL));
  const states: Array<string> = [`a command on ${execPlan.provider}`];
  if (tails.cutOffEnd >= 4) states.push("the tail starts inside a secret");
  if (tails.cutOffEnd > 0 && tails.cutOffEnd < 4)
    states.push("the tail starts in a secret's last 3 characters");
  const cutOff = text.slice(text.length - TAIL, text.length - TAIL + tails.cutOffEnd);
  if (Buffer.byteLength(cutOff) > cutOff.length)
    states.push("the tail starts inside a secret with wide characters");
  if (
    execPlan.env.some(
      (entry) => entry.redacted && execPlan.secrets.some((secret) => entry.value.includes(secret)),
    )
  )
    states.push("a secret inside a secret env value");
  if (execPlan.timeoutSeconds > 300) states.push("a long command");
  if (execPlan.cwd !== null) states.push("a working directory");
  return {
    exitCode: execPlan.exitCode,
    seen: execPlan.env.map((entry) => `=${entry.value}`),
    cwd: stableCwdOf(execPlan),
    tails,
    needles: [...execPlan.env.map((entry) => entry.value), ...execPlan.secrets],
    states,
  };
};

// The driver: one exec through the real client, against the provider's fake.

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The command: write what it sees to a file the oracle reads back, print, and exit. */
const commandOf = (execPlan: ExecPlan, dumpPath: string) => {
  const seen = execPlan.env.map((entry) => `"\${${entry.name}+=}\${${entry.name}-}"`);
  const pieces = execPlan.printed.map((piece) => {
    if ("text" in piece) return quoted(piece.text);
    if ("env" in piece) return `"$${execPlan.env[piece.env]?.name ?? ""}"`;
    return quoted(execPlan.secrets[piece.secret] ?? "");
  });
  return [
    `printf '%s\\0' "$(pwd)" ${seen.join(" ")} > ${quoted(dumpPath)}`,
    `printf '%s' ${pieces.join(" ")}`,
    `exit ${execPlan.exitCode}`,
  ].join("\n");
};

const cwdOf = (execPlan: ExecPlan) => {
  if (execPlan.cwd === null) return {};
  return { cwd: execPlan.cwd };
};

type Driven = {
  readonly execRun: ExecRun;
  readonly seen: ReadonlyArray<string> | null;
};

/**
 * Each law runs its own exec: a run shared between laws would reach the client only in the first,
 * so a change the others would see goes unseen there.
 */
const drive = (execPlan: ExecPlan) => {
  const dumpPath = newDumpPath();
  const env = Object.fromEntries(
    execPlan.env.map((entry) => {
      if (entry.redacted) return [entry.name, Redacted.make(entry.value)];
      return [entry.name, entry.value];
    }),
  );
  const driven = runExec(
    execPlan.provider,
    { chunkBytes: execPlan.chunkBytes },
    {
      command: commandOf(execPlan, dumpPath),
      ...cwdOf(execPlan),
      env,
      secrets: execPlan.secrets.map((secret) => Redacted.make(secret)),
      timeout: Duration.seconds(execPlan.timeoutSeconds),
    },
  ).then((execRun): Driven => {
    const dump = readDump(dumpPath);
    if (dump === null) return { execRun, seen: null };
    return { execRun, seen: dump.toString("utf8").split("\0").slice(0, -1) };
  });
  return driven;
};

/** A span's or trace's random id, which the HTTP client's tracing headers (`b3`, `traceparent`) carry. */
const TRACE_ID = /\b[0-9a-f]{16}(?:[0-9a-f]{16})?\b/gu;

export const driver = async (
  execPlan: ExecPlan,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const driven = await drive(execPlan);
  observe(
    "requests",
    driven.execRun.requests.map((seenRequest) => ({
      method: seenRequest.method,
      url: stableText(seenRequest.url),
      headers: Object.fromEntries(
        Object.entries(seenRequest.headers).map(([name, value]) => [
          name,
          stableText(value).replaceAll(TRACE_ID, "<trace id>"),
        ]),
      ),
      body: stableText(seenRequest.body),
    })),
  );
  observe("answer", driven.execRun.answer);
  observe("seen", driven.seen?.map(stableText) ?? null);
};

// The checks.

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

export const isAnswer = (
  value: unknown,
): value is { readonly exitCode: number; readonly outputTail: string } =>
  typeof value === "object" &&
  value !== null &&
  "outputTail" in value &&
  typeof value.outputTail === "string" &&
  "exitCode" in value &&
  typeof value.exitCode === "number";

export const isRequests = (value: unknown): value is ReadonlyArray<SeenRequest> =>
  Array.isArray(value);

/** What a request shows besides the script, and the base64 and percent-encoded text in it, decoded. */
const visibleTextsOf = (seenRequest: SeenRequest) => {
  const texts = [
    `${seenRequest.method} ${seenRequest.url}`,
    JSON.stringify(seenRequest.headers),
    seenRequest.body,
  ];
  const decoded = texts.flatMap((text) => {
    const encodedRuns = text.match(/[A-Za-z0-9+/_-]{12,}={0,2}/gu) ?? [];
    const fromBase64 = encodedRuns.map((run) => Buffer.from(run, "base64").toString("utf8"));
    try {
      return [...fromBase64, decodeURIComponent(text.replaceAll("+", " "))];
    } catch {
      return fromBase64;
    }
  });
  return [...texts, ...decoded];
};

export const checkArguments = (observations: ReadonlyArray<Observation>, expected: Expected) => {
  const requests = observed(observations, "requests");
  if (!isRequests(requests)) return violation("requests", "no requests were recorded", "arguments");
  for (const [index, seenRequest] of requests.entries()) {
    for (const text of visibleTextsOf(seenRequest)) {
      const needle = expected.needles.find((candidate) => text.includes(candidate));
      if (needle !== undefined)
        return violation(
          `request ${index}`,
          `the provider saw ${JSON.stringify(needle)} outside the script, in ${seenRequest.method} ${seenRequest.url}`,
          "arguments",
          { actual: text, expected: "no env value and no secret" },
        );
    }
  }
  return pass;
};

export const checkScript = (observations: ReadonlyArray<Observation>, expected: Expected) => {
  const answer = observed(observations, "answer");
  if (!isAnswer(answer))
    return violation("answer", "exec failed", "script", { actual: answer, expected: "an answer" });
  const exitCode = differs("exit code", "script", answer.exitCode, expected.exitCode);
  if (exitCode !== undefined) return exitCode;
  const seen = observed(observations, "seen");
  if (!Array.isArray(seen))
    return violation("seen", "the command did not run", "script", {
      actual: seen,
      expected: "a run",
    });
  const [cwd, ...values] = seen;
  if (expected.cwd !== null) {
    const inCwd = differs("cwd", "script", cwd, expected.cwd);
    if (inCwd !== undefined) return inCwd;
  }
  return differs("env", "script", values, expected.seen) ?? pass;
};

export const checkRedactedTail = (observations: ReadonlyArray<Observation>, expected: Expected) => {
  const answer = observed(observations, "answer");
  if (!isAnswer(answer))
    return violation("answer", "exec failed", "redacted tail", {
      actual: answer,
      expected: "an answer",
    });
  const kept = collapsed(answer.outputTail);
  if (kept === expected.tails.hidden || kept === expected.tails.shown) return pass;
  return violation(
    "outputTail",
    "the kept output is not the end of the output with its secrets replaced",
    "redacted tail",
    { actual: kept, expected: expected.tails.hidden },
  );
};
