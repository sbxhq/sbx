/**
 * This oracle owns where a coding agent's session token goes when sbx starts the vendor's runner in
 * a sandbox: the `RunnerLaunch` each vendor's `launchOf` builds, which `AgentDispatch` hands to
 * `exec` as the start script's env, prepare step and command. It owns every vendor's `launchOf`
 * through `apps/server/src/agent/runner/agentRunnerOf.ts#agentRunnerOf`.
 *
 * ```ts
 * agentRunnerOf(vendor).launchOf({ sessionId, token: Redacted.make("tok…"), vendorUrl, runnerId, runnerVersion, checkout })
 * // → env holds the token once, as a Redacted value; prepare, command and the plain env values never hold it
 * ```
 *
 * `exec` keeps a secret env value out of the provider's arguments and redacts it from the output,
 * but only a value it is told is secret. A token written into the runner's command, or into a plain
 * env value beside it, would reach the VM all the same, yet print in clear in the start's output, in
 * the journal and in the logs. So the token must arrive only as a `Redacted` env value, and the
 * prepare step and the command may name it only through that variable (`$CURSOR_AUTH_TOKEN`).
 *
 * The law, from `AgentRunner.ts` ("The session's token is here, as a secret value, never in
 * `command`") and AGENTS.md, Coding agents ("the session's token only in that script's env, as a
 * `Redacted` value, never in a journal, a table, a log or a provider's arguments"): for every vendor
 * and every session, exactly one env value is a `Redacted` holding the token, and no other part of
 * the launch (prepare, command, plain env values, other env names) holds the token in plain text,
 * base64 or percent-encoding.
 *
 * The model is the token itself: where it may be, and where it may not. Histories cover every vendor,
 * with and without a checkout, a vendor URL, a runner id and a version, and tokens of every shape,
 * quotes and non-ASCII characters included. The driver calls the real `launchOf` and observes, for
 * each part, whether the token is in it.
 *
 * Limits: the token is at least 12 characters and drawn apart from the other fields' characters, so
 * no field holds it by chance. What the runner's own process prints is the vendor's; `exec` redacts
 * the token from it as a secret env value (`secrets-exec.oracle.test.ts`).
 */
import { AgentVendors } from "@sbx/contract";
import { agentRunnerOf } from "@sbx/server/agent/runner/agentRunnerOf";
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import * as Redacted from "effect/Redacted";
import * as fc from "fast-check";

const VENDORS = Object.values(AgentVendors);
const FIELD_CHARACTERS = Array.from("abcdefghijklmnopqrstuvwxyz0123456789-./:");
const TOKEN_CHARACTERS = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ_'\"$`\\ ß🔑");

const field = fc.string({
  unit: fc.constantFrom(...FIELD_CHARACTERS),
  minLength: 1,
  maxLength: 24,
});

const launchHistories = fc.record({
  vendor: fc.constantFrom(...VENDORS),
  token: fc.string({ unit: fc.constantFrom(...TOKEN_CHARACTERS), minLength: 12, maxLength: 40 }),
  sessionId: field,
  vendorUrl: fc.option(field, { nil: null }),
  runnerId: fc.option(field, { nil: null }),
  runnerVersion: fc.option(field, { nil: null }),
  checkout: fc.option(fc.record({ path: field, defaultBranch: field }), { nil: null }),
});
type LaunchHistory = typeof launchHistories extends fc.Arbitrary<infer History> ? History : never;

/** The forms of the token a reader of a log would recognize. */
const formsOf = (token: string) => [
  token,
  Buffer.from(token).toString("base64"),
  encodeURIComponent(token),
];

type TokenPlaces = {
  readonly redactedTokens: number;
  readonly elsewhere: ReadonlyArray<string>;
};

const driver = (
  launchHistory: LaunchHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  try {
    observeTokenPlaces(launchHistory, observe);
  } catch (error) {
    observe("token places", `threw: ${String(error)}`);
  }
};

const observeTokenPlaces = (
  launchHistory: LaunchHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const launch = agentRunnerOf(launchHistory.vendor).launchOf({
    ...launchHistory,
    token: Redacted.make(launchHistory.token),
  });
  const forms = formsOf(launchHistory.token);
  const holdsToken = (text: string) => forms.some((form) => text.includes(form));
  const elsewhere: Array<string> = [];
  if (holdsToken(launch.prepare)) elsewhere.push("prepare");
  if (holdsToken(launch.command)) elsewhere.push("command");
  let redactedTokens = 0;
  for (const [name, value] of Object.entries(launch.env)) {
    if (holdsToken(name)) elsewhere.push(`the name ${name}`);
    if (typeof value === "string") {
      if (holdsToken(value)) elsewhere.push(`env ${name}`);
    } else if (Redacted.value(value) === launchHistory.token) {
      redactedTokens += 1;
    } else if (holdsToken(Redacted.value(value))) {
      elsewhere.push(`secret env ${name}, inside another value`);
    }
  }
  const tokenPlaces: TokenPlaces = { redactedTokens, elsewhere };
  observe("token places", tokenPlaces);
};

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

oracleProperty({
  id: "secrets/runner-token",
  owns: ["apps/server/src/agent/runner/agentRunnerOf.ts#agentRunnerOf"],
  law: {
    statement:
      "For every vendor and every session, exactly one env value of the runner's launch is a Redacted holding the session's token, and no other part of the launch (prepare, command, plain env values, env names) holds the token in plain text, base64 or percent-encoding.",
    authority:
      "AgentRunner.ts RunnerLaunch.env (the session's token is here, as a secret value, never in command); AGENTS.md, Coding agents (the session's token only in that script's env, as a Redacted value, never in a journal, a table, a log or a provider's arguments).",
    limits:
      "Tokens are at least 12 characters, drawn apart from the other fields' characters. What the runner prints is checked by exec's redaction, not here.",
  },
  histories: {
    arbitrary: launchHistories,
    states: VENDORS.map((vendor) => `a launch for ${vendor}`),
    measured: ["a launch with a checkout"],
    runs: 100,
    fixedSeeds: [1],
    constructed: VENDORS.map((vendor) => ({
      name: `a token with quotes for ${vendor}`,
      enters: [`a launch for ${vendor}`],
      build: (): LaunchHistory => ({
        vendor,
        token: "ABC'DEF\"GHI$`JKL\\ ß🔑",
        sessionId: "session-1",
        vendorUrl: "https://vendor.example",
        runnerId: "runner-1",
        runnerVersion: "1.0",
        checkout: null,
      }),
    })),
  },
  model: (): TokenPlaces => ({ redactedTokens: 1, elsewhere: [] }),
  reached: (launchHistory) => {
    const states = [`a launch for ${launchHistory.vendor}`];
    if (launchHistory.checkout !== null) states.push("a launch with a checkout");
    return states;
  },
  driver,
  check: (_launchHistory, observations, expected) =>
    differs("token places", "runner token", observed(observations, "token places"), expected) ??
    pass,
  calibrations: [
    {
      name: "the token in the command",
      law: "runner token",
      history: { constructed: `a token with quotes for ${AgentVendors.Amp}` },
      corrupt: (trace) =>
        trace.map((observation) => ({
          ...observation,
          value: { redactedTokens: 1, elsewhere: ["command"] },
        })),
    },
  ],
});
