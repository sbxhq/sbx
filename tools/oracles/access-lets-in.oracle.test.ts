/**
 * This oracle owns who gets into a sandbox over the server's entry points: the SSH relay's
 * `GET /api/sandboxes/:sandboxId/ssh` (`SshRelay.connect`) and a sandbox's processes and their
 * logs (`Processes.list`, `Processes.streamLog`), all deciding with the contract's `letsIn`.
 *
 * ```ts
 * connect(creator, theirSandbox)       // → 204, after waking it as the creator
 * connect(colleague, theirSandbox)     // → 403, and nothing woken
 * connect(colleague, pullRequestSandbox) // → 204: a sandbox without a creator lets in every member
 * listProcesses(colleague, theirSandbox) // → ProcessesNotYours, and the VM is never reached
 * connect(outsider, pullRequestSandbox)  // → 403
 * ```
 *
 * A colleague runs `sbx ssh` on someone's paused sandbox: is the answer only a 403, or has the
 * relay already woken the sandbox (as the colleague, on the team's bill) before it refused?
 *
 * Three things decide every answer. The person: signed in or not, and a member of the sandbox's
 * organization or not. The creator: a person's sandbox has one, a pull request's has none. The
 * wake: the relay asks `SandboxStore.ensure` to bring the sandbox up as the person who connects,
 * and the processes reach the VM through the connection's provider client.
 *
 * The laws. For every signed-in member and every sandbox that exists and isn't being deleted, each
 * entry point refuses them as not theirs (403, or `ProcessesNotYours`) and wakes or reaches nothing
 * exactly when the sandbox has a creator other than them ("A sandbox a person creates is
 * creator-only ... `letsIn` lets in its creator, or every member when it has none, and is the one
 * rule the relay, the CLI and the web app ask", AGENTS.md, Sign-in; letsIn.ts's doc comment). The
 * relay answers 401 to nobody signed in, 404 for a missing or deleting sandbox, 403 to a
 * non-member, and only then wakes the sandbox as that person: 402 when the plan's running limit
 * refuses, 409 when it failed, 503 until it runs on a VM, 204 when it does, and with an upgrade it
 * opens the VM's connection (SshRelay.ts's doc comments). The processes answer the same way: a
 * list asked in another organization finds no sandbox, a log stream answers 401, 404 to a
 * non-member, 403 not theirs, 409 while it isn't running, and only a running sandbox's VM is ever
 * reached (Processes.ts's doc comments: "Only whom the sandbox lets in reads them ... reading them
 * is nobody's use and wakes nothing").
 *
 * The model is a pure function from the sandbox, the readiness `ensure` gives and each request to
 * the answer, written from those sentences. The driver builds the real `SshRelay` and `Processes`
 * over mocked `Auth`, `SandboxStore`, `Connection` and `SandboxCredential`, whose calls it records:
 * `ensure` and its actor (the wake) and `clientFor` (reaching the VM). Histories are one sandbox and
 * a sequence of requests by its creator, a colleague and someone else, each signed in or not and a
 * member or not.
 *
 * Limits: `ensure`'s readiness is generated, not derived from the state, since what `ensure` does
 * with a state is the sandbox machine's oracle. The open connection's checks every 30 seconds
 * (`closeEventOf`), the frames it passes and the log's WebSocket need a provider's WebSocket, which
 * no history opens: the provider client always fails here. The CLI (`apps/cli/src/ssh/`) and the
 * web app call `letsIn` themselves on the API's `createdByUserId`; they are not driven.
 */
import {
  NoConnection,
  RunningSandboxLimitReached,
  SandboxNotFound,
  type SandboxState,
  SandboxStates,
} from "@sbx/contract";
import { Auth } from "@sbx/server/auth/Auth";
import { Connection } from "@sbx/server/connection/Connection";
import { SandboxCredential } from "@sbx/server/sandbox/SandboxCredential";
import { Actor, SandboxStore } from "@sbx/server/sandbox/SandboxStore";
import { differs, oracleProperty, type Observation, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import {
  endingOf,
  loadOwned,
  organizationIdOf,
  sandboxIdOf,
  storedSandboxOf,
  unusedVerifications,
  userIdOf,
} from "./access-fakes.ts";

/** People by number: 1 creates the sandbox when it has a creator, 2 is a colleague, 3 anyone else. */
const PEOPLE = [1, 2, 3] as const;
type Person = (typeof PEOPLE)[number];

const ENTRIES = ["relay check", "relay connection", "list processes", "stream a log"] as const;
type Entry = (typeof ENTRIES)[number];

const READINESS = ["ready", "wait", "failed", "limit"] as const;
type Readiness = (typeof READINESS)[number];

const STATES: ReadonlyArray<SandboxState> = Object.values(SandboxStates);

const request = fc.record({
  entry: fc.constantFrom<Entry>(...ENTRIES),
  person: fc.constantFrom<Person>(...PEOPLE),
  signedIn: fc.oneof({ arbitrary: fc.constant(true), weight: 5 }, fc.constant(false)),
  member: fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, fc.constant(false)),
});
type AccessRequest = typeof request extends fc.Arbitrary<infer Request> ? Request : never;

const accessHistories = fc.record({
  exists: fc.oneof({ arbitrary: fc.constant(true), weight: 6 }, fc.constant(false)),
  creator: fc.constantFrom<Person | null>(null, 1),
  state: fc.oneof(
    {
      arbitrary: fc.constantFrom<SandboxState>(SandboxStates.Running, SandboxStates.Paused),
      weight: 3,
    },
    fc.constantFrom<SandboxState>(...STATES),
  ),
  hasVm: fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, fc.constant(false)),
  readiness: fc.constantFrom<Readiness>(...READINESS),
  requests: fc.array(request, { minLength: 1, maxLength: 8 }),
});
type AccessHistory = typeof accessHistories extends fc.Arbitrary<infer History> ? History : never;

/** What a caller sees of one request, and what the request set off on the way. */
const Answer = Schema.Struct({
  status: Schema.NullOr(Schema.Finite),
  failure: Schema.NullOr(Schema.String),
  /** Whom the relay woke the sandbox as, if it did. */
  wokeAs: Schema.NullOr(Schema.Literals(PEOPLE)),
  reachedVm: Schema.Boolean,
});
type Answer = typeof Answer.Type;
const isAnswer = Schema.is(Answer);

const refusedWith = (status: number): Answer => ({
  status,
  failure: null,
  wokeAs: null,
  reachedVm: false,
});
const failedWith = (failure: string, reachedVm = false): Answer => ({
  status: null,
  failure,
  wokeAs: null,
  reachedVm,
});

/** AGENTS.md, Sign-in: its creator, or every member when it has none. */
const isLetIn = (accessHistory: AccessHistory, person: Person) =>
  accessHistory.creator === null || accessHistory.creator === person;

const isGone = (accessHistory: AccessHistory) =>
  !accessHistory.exists || accessHistory.state === SandboxStates.Deleting;

const runsOnVm = (accessHistory: AccessHistory) =>
  accessHistory.state === SandboxStates.Running && accessHistory.hasVm;

/** SshRelay.connect's doc comments: who first, then the wake, then whether it runs. */
const relayAnswer = (accessHistory: AccessHistory, accessRequest: AccessRequest): Answer => {
  if (!accessRequest.signedIn) return refusedWith(401);
  if (isGone(accessHistory)) return refusedWith(404);
  if (!accessRequest.member || !isLetIn(accessHistory, accessRequest.person)) {
    return refusedWith(403);
  }
  const woken = { failure: null, wokeAs: accessRequest.person, reachedVm: false };
  if (accessHistory.readiness === "limit") return { ...woken, status: 402 };
  if (accessHistory.readiness === "failed") return { ...woken, status: 409 };
  if (accessHistory.readiness === "wait" || !accessHistory.hasVm) {
    return { ...woken, status: 503 };
  }
  if (accessRequest.entry === "relay check") return { ...woken, status: 204 };
  // The provider never answers here, so the relay says SSH isn't answering yet.
  return { ...woken, status: 503, reachedVm: true };
};

/**
 * Processes.ts: a list is asked in the person's organization, which the API checked they belong
 * to, so a non-member's names another organization, where the sandbox isn't.
 */
const listAnswer = (accessHistory: AccessHistory, accessRequest: AccessRequest): Answer => {
  if (!accessHistory.exists || !accessRequest.member) return failedWith("SandboxNotFound");
  if (!isLetIn(accessHistory, accessRequest.person)) return failedWith("ProcessesNotYours");
  return failedWith("ProcessesUnavailable", runsOnVm(accessHistory));
};

const streamAnswer = (accessHistory: AccessHistory, accessRequest: AccessRequest): Answer => {
  if (!accessRequest.signedIn) return refusedWith(401);
  if (!accessHistory.exists || !accessRequest.member) return refusedWith(404);
  if (!isLetIn(accessHistory, accessRequest.person)) return refusedWith(403);
  return { ...refusedWith(409), reachedVm: runsOnVm(accessHistory) };
};

const answerOf = (accessHistory: AccessHistory, accessRequest: AccessRequest): Answer => {
  if (accessRequest.entry === "list processes") return listAnswer(accessHistory, accessRequest);
  if (accessRequest.entry === "stream a log") return streamAnswer(accessHistory, accessRequest);
  return relayAnswer(accessHistory, accessRequest);
};

type Expected = {
  readonly answers: ReadonlyArray<Answer>;
  readonly states: ReadonlyArray<string>;
};

/** Whether the law's domain holds the request: a signed-in member, at a sandbox still there. */
const isInLetsInDomain = (accessHistory: AccessHistory, accessRequest: AccessRequest) =>
  accessRequest.signedIn && accessRequest.member && !isGone(accessHistory);

const statesOf = (accessHistory: AccessHistory) => {
  const states = new Set<string>();
  for (const accessRequest of accessHistory.requests) {
    if (!accessRequest.signedIn) states.add("signed out");
    else if (isGone(accessHistory)) states.add("a missing or deleting sandbox");
    else if (!accessRequest.member) states.add("a non-member");
    else if (!isLetIn(accessHistory, accessRequest.person)) states.add("refused as not theirs");
    else if (accessHistory.creator === null) states.add("let in without a creator");
    else states.add("let in as its creator");
    if (answerOf(accessHistory, accessRequest).reachedVm) states.add("the VM is reached");
  }
  return [...states];
};

const model = (accessHistory: AccessHistory): Expected => ({
  answers: accessHistory.requests.map((accessRequest) => answerOf(accessHistory, accessRequest)),
  states: statesOf(accessHistory),
});

const ORGANIZATION = organizationIdOf(1);
const OTHER_ORGANIZATION = organizationIdOf(2);
const SANDBOX = sandboxIdOf(1);

/** One request against the real services over mocks that record the wake and the VM's client. */
const answerFromProduction = async (
  accessHistory: AccessHistory,
  accessRequest: AccessRequest,
): Promise<Answer | { readonly crashed: string }> => {
  const wokeAs: Array<Person> = [];
  let reachedVm = false;
  let createdByUserId = null;
  if (accessHistory.creator !== null) createdByUserId = userIdOf(accessHistory.creator);
  let externalId = null;
  if (accessHistory.hasVm) externalId = "vm-1";
  const storedSandbox = storedSandboxOf({
    id: SANDBOX,
    organizationId: ORGANIZATION,
    createdByUserId,
    state: accessHistory.state,
    externalId,
  });
  const userId = userIdOf(accessRequest.person);
  let signedInUser = Option.none<typeof userId>();
  if (accessRequest.signedIn) signedInUser = Option.some(userId);
  const mocks = Layer.mergeAll(
    Layer.mock(Auth)({
      verifications: unusedVerifications,
      personOf: () => Effect.succeed(signedInUser),
      isMember: (memberUserId, organizationId) =>
        Effect.succeed(
          accessRequest.member && memberUserId === userId && organizationId === ORGANIZATION,
        ),
    }),
    Layer.mock(SandboxStore)({
      findOne: (sandboxId, organizationId) => {
        if (
          !accessHistory.exists ||
          sandboxId !== SANDBOX ||
          (organizationId !== undefined && organizationId !== ORGANIZATION)
        ) {
          return Effect.fail(new SandboxNotFound({ message: "There is no such sandbox." }));
        }
        return Effect.succeed(storedSandbox);
      },
      ensure: (ensured) => {
        const actorPerson = PEOPLE.find(
          (person) =>
            Actor.$is("Person")(ensured.actor) && ensured.actor.userId === userIdOf(person),
        );
        if (actorPerson !== undefined) wokeAs.push(actorPerson);
        if (accessHistory.readiness === "limit") {
          return Effect.fail(
            new RunningSandboxLimitReached({
              plan: "free",
              limit: 1,
              message: "The plan's running limit is reached.",
            }),
          );
        }
        if (accessHistory.readiness === "failed") {
          return Effect.succeed({ status: "failed", message: "The sandbox failed." } as const);
        }
        return Effect.succeed({
          status: accessHistory.readiness,
          message: "The sandbox is running.",
        } as const);
      },
    }),
    Layer.mock(Connection)({
      clientFor: () => {
        reachedVm = true;
        return Effect.fail(new NoConnection({ providerId: null, message: "No provider here." }));
      },
    }),
    Layer.mock(SandboxCredential)({
      credentialOf: () => Redacted.make("credential"),
      startOf: () => null,
      guardTokenOf: () => Redacted.make("guard"),
    }),
    FetchHttpClient.layer,
  );
  const ownedModules = await loadOwned(() =>
    Promise.all([import("@sbx/server/ssh/SshRelay"), import("@sbx/server/process/Processes")]),
  );
  if ("crashed" in ownedModules) return ownedModules;
  const [{ SshRelay }, { Processes }] = ownedModules;
  const services = Layer.mergeAll(SshRelay.layerNoDeps, Processes.layerNoDeps).pipe(
    Layer.provide(mocks),
  );
  const headers: Record<string, string> = {};
  if (accessRequest.entry === "relay connection") {
    headers.upgrade = "websocket";
    headers.connection = "Upgrade";
  }
  const httpServerRequest = HttpServerRequest.fromWeb(
    new Request("http://sbx.test/api/sandboxes/ssh", { headers }),
  );
  const ending = await endingOf(
    Effect.gen(function* () {
      if (accessRequest.entry === "list processes") {
        const processes = yield* Processes;
        let organizationId = OTHER_ORGANIZATION;
        if (accessRequest.member) organizationId = ORGANIZATION;
        yield* processes.list(SANDBOX, organizationId, userId);
        return null;
      }
      if (accessRequest.entry === "stream a log") {
        const processes = yield* Processes;
        return yield* processes.streamLog(httpServerRequest, SANDBOX, "app", 10);
      }
      const sshRelay = yield* SshRelay;
      return yield* sshRelay.connect(httpServerRequest, SANDBOX);
    }),
    services,
  );
  if (ending.kind === "died") return { crashed: ending.defect };
  const seen = { wokeAs: wokeAs.at(-1) ?? null, reachedVm };
  if (ending.kind === "failed") return { ...seen, status: null, failure: ending.tag };
  return { ...seen, status: ending.value?.status ?? null, failure: null };
};

const driver = async (
  accessHistory: AccessHistory,
  observe: (checkpoint: string, value: Answer | { readonly crashed: string }) => void,
) => {
  // Each request gets services of its own, so they don't wait on each other.
  const answers = await Promise.all(
    accessHistory.requests.map((accessRequest) =>
      answerFromProduction(accessHistory, accessRequest),
    ),
  );
  for (const [index, answer] of answers.entries()) observe(`request ${index}`, answer);
};

const answerAt = (observations: ReadonlyArray<Observation>, index: number) =>
  observations.find((observation) => observation.checkpoint === `request ${index}`)?.value;

/** Compares each request's answer, as `project` sees it, and names the first that differs. */
const compareAnswers = (
  law: string,
  accessHistory: AccessHistory,
  observations: ReadonlyArray<Observation>,
  expected: Expected,
  inDomain: (accessRequest: AccessRequest) => boolean,
  project: (answer: Observation["value"]) => object,
) => {
  for (const [index, accessRequest] of accessHistory.requests.entries()) {
    if (!inDomain(accessRequest)) continue;
    const difference = differs(
      `request ${index}`,
      law,
      project(answerAt(observations, index)),
      project(expected.answers[index]),
    );
    if (difference !== undefined) return difference;
  }
  return pass;
};

/** The lets-in law's view: refused as not theirs, and whether anything was woken or reached. */
const letsInView = (value: Observation["value"]) => {
  if (!isAnswer(value)) return { notAnAnswer: value };
  return {
    notTheirs: value.status === 403 || value.failure === "ProcessesNotYours",
    touched: value.wokeAs !== null || value.reachedVm,
  };
};

const wholeAnswer = (value: Observation["value"]) => {
  if (!isAnswer(value)) return { notAnAnswer: value };
  return value;
};

const requestOf = (
  entry: Entry,
  person: Person,
  member = true,
  signedIn = true,
): AccessRequest => ({ entry, person, member, signedIn });

const everyEntry = (person: Person, member = true, signedIn = true) =>
  ENTRIES.map((entry) => requestOf(entry, person, member, signedIn));

const sandboxOf = (
  creator: Person | null,
  sandboxState: SandboxState = SandboxStates.Running,
): Omit<AccessHistory, "requests"> => ({
  exists: true,
  creator,
  state: sandboxState,
  hasVm: true,
  readiness: "ready",
});

const constructed = [
  {
    name: "a colleague at a person's paused sandbox",
    enters: ["refused as not theirs", "let in as its creator"],
    build: (): AccessHistory => ({
      ...sandboxOf(1, SandboxStates.Paused),
      readiness: "wait",
      requests: [...everyEntry(2), ...everyEntry(1)],
    }),
  },
  {
    name: "a colleague at a person's running sandbox",
    enters: ["refused as not theirs", "let in as its creator", "the VM is reached"],
    build: (): AccessHistory => ({
      ...sandboxOf(1),
      requests: [...everyEntry(2), ...everyEntry(1)],
    }),
  },
  {
    name: "colleagues at a pull request's sandbox",
    enters: ["let in without a creator", "the VM is reached"],
    build: (): AccessHistory => ({
      ...sandboxOf(null),
      requests: [...everyEntry(2), ...everyEntry(3)],
    }),
  },
  {
    name: "a non-member at a pull request's sandbox",
    enters: ["a non-member"],
    build: (): AccessHistory => ({ ...sandboxOf(null), requests: everyEntry(3, false) }),
  },
  {
    name: "the creator after leaving the organization",
    enters: ["a non-member"],
    build: (): AccessHistory => ({ ...sandboxOf(1), requests: everyEntry(1, false) }),
  },
  {
    name: "signed out",
    enters: ["signed out"],
    build: (): AccessHistory => ({ ...sandboxOf(null), requests: everyEntry(1, true, false) }),
  },
  {
    name: "a sandbox being deleted",
    enters: ["a missing or deleting sandbox"],
    build: (): AccessHistory => ({
      ...sandboxOf(null, SandboxStates.Deleting),
      requests: [...everyEntry(1), ...everyEntry(2)],
    }),
  },
  {
    name: "a sandbox that isn't there",
    enters: ["a missing or deleting sandbox"],
    build: (): AccessHistory => ({ ...sandboxOf(1), exists: false, requests: everyEntry(1) }),
  },
  {
    name: "the plan's limit, a failure and no VM",
    enters: ["let in as its creator"],
    build: (): AccessHistory => ({
      ...sandboxOf(1),
      readiness: "limit",
      requests: [requestOf("relay check", 1), requestOf("relay connection", 1)],
    }),
  },
  {
    name: "a failed sandbox",
    enters: ["let in as its creator"],
    build: (): AccessHistory => ({
      ...sandboxOf(1, SandboxStates.Failed),
      readiness: "failed",
      requests: everyEntry(1),
    }),
  },
  {
    name: "a running sandbox without its VM",
    enters: ["let in without a creator"],
    build: (): AccessHistory => ({ ...sandboxOf(null), hasVm: false, requests: everyEntry(2) }),
  },
];

const histories = {
  arbitrary: accessHistories,
  states: [
    "refused as not theirs",
    "let in as its creator",
    "let in without a creator",
    "a non-member",
    "signed out",
    "a missing or deleting sandbox",
    "the VM is reached",
  ],
  runs: 40,
  fixedSeeds: [1],
  constructed,
  bases: 2,
};

/** Lets the first refused-as-not-theirs request in, waking its sandbox. */
const letFirstRefusalIn = (trace: ReadonlyArray<Observation>) => {
  const refusal = trace.find((observation) => {
    const value = observation.value;
    return isAnswer(value) && value.status === 403;
  });
  return trace.map((observation) => {
    if (observation !== refusal || !isAnswer(observation.value)) return observation;
    return { ...observation, value: { ...observation.value, status: 204, wokeAs: 2 } };
  });
};

oracleProperty({
  id: "access/lets-in",
  owns: [
    "packages/contract/src/sandbox/letsIn.ts",
    "apps/server/src/ssh/SshRelay.ts",
    "apps/server/src/process/Processes.ts",
  ],
  law: {
    statement:
      "For every signed-in member and every sandbox that exists and isn't being deleted, the SSH relay's check and connection, the processes' list and a process's log refuse them as not theirs (403, or ProcessesNotYours), waking and reaching nothing, exactly when the sandbox has a creator other than them.",
    authority:
      "AGENTS.md, Sign-in: 'A sandbox a person creates is creator-only ... letsIn (the contract's sandbox/letsIn.ts) lets in its creator, or every member when it has none (a pull request's), and is the one rule the relay, the CLI and the web app ask'; letsIn.ts's doc comment; Processes.ts: 'Only whom the sandbox lets in reads them'.",
    limits:
      "The CLI and the web app call letsIn themselves and are not driven; the open connection's 30-second checks need a provider's WebSocket, which no history opens.",
  },
  histories,
  model,
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    compareAnswers(
      "lets in",
      accessHistory,
      observations,
      expected,
      (accessRequest) => isInLetsInDomain(accessHistory, accessRequest),
      letsInView,
    ),
  calibrations: [
    {
      name: "a colleague let into a person's sandbox",
      law: "lets in",
      history: { constructed: "a colleague at a person's running sandbox" },
      corrupt: letFirstRefusalIn,
    },
  ],
});

oracleProperty({
  id: "access/relay-answers",
  owns: ["apps/server/src/ssh/SshRelay.ts"],
  law: {
    statement:
      "For every person and every sandbox, the SSH relay answers 401 to nobody signed in, 404 for a missing or deleting sandbox, 403 to a non-member or someone letsIn refuses, and only then wakes the sandbox as that person (SandboxStore.ensure, goal running): 402 when the plan's limit refuses, 409 when it failed, 503 until it runs on a VM, 204 when it does; with an upgrade it opens the VM's connection.",
    authority:
      "SshRelay.ts, SshRelay's and connect's doc comments ('checks who connects, wakes a paused sandbox'; 'Without an upgrade it only answers whether a connection would open now: 204, or why not'); AGENTS.md, Sign-in ('lets in members of the sandbox's organization (only its creator, below), wakes a paused sandbox').",
    limits:
      "A non-member hears 403 at a sandbox that exists and 404 at one that doesn't or is being deleted, as the relay answers today; the processes' log answers a non-member 404. The provider never answers, so a connection ends at 503.",
  },
  histories,
  model,
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    compareAnswers(
      "relay answers",
      accessHistory,
      observations,
      expected,
      (accessRequest) =>
        accessRequest.entry === "relay check" || accessRequest.entry === "relay connection",
      wholeAnswer,
    ),
  calibrations: [
    {
      name: "a sandbox woken as the wrong person",
      law: "relay answers",
      history: { constructed: "colleagues at a pull request's sandbox" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (!isAnswer(observation.value) || observation.value.wokeAs === null) return observation;
          return { ...observation, value: { ...observation.value, wokeAs: 1 } };
        }),
    },
  ],
});

oracleProperty({
  id: "access/processes-answers",
  owns: ["apps/server/src/process/Processes.ts"],
  law: {
    statement:
      "For every person and every sandbox, a processes list asked in another organization finds no sandbox, and a log stream answers 401 to nobody signed in and 404 to a non-member; both refuse whom letsIn refuses (ProcessesNotYours, 403), answer a sandbox that isn't running on a VM as unavailable (409), and reach the VM only for a running sandbox they let in.",
    authority:
      "Processes.ts, Processes' doc comment ('Only whom the sandbox lets in reads them (letsIn) ... reading them is nobody's use and wakes nothing') and readable's ('Without an organization ... the person must be a member of the sandbox's').",
    limits:
      "The provider client always fails, so a reached VM answers ProcessesUnavailable; the processes' answer once a VM answers is not this oracle's.",
  },
  histories,
  model,
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    compareAnswers(
      "processes answers",
      accessHistory,
      observations,
      expected,
      (accessRequest) =>
        accessRequest.entry === "list processes" || accessRequest.entry === "stream a log",
      wholeAnswer,
    ),
  calibrations: [
    {
      name: "a paused sandbox's VM reached for its logs",
      law: "processes answers",
      history: { constructed: "a colleague at a person's paused sandbox" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (!isAnswer(observation.value) || observation.value.status !== 409) return observation;
          return { ...observation, value: { ...observation.value, reachedVm: true } };
        }),
    },
  ],
});
