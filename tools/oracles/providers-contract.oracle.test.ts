/**
 * This oracle owns the provider client contract on the provider's own table of VMs: what each call
 * of a `ProviderClient` built by `makeProviderClient` answers and leaves at the provider, through
 * lost answers, refused requests and calls replayed with the same operation id. It owns the
 * Superserve, InstaBox, Sail, Beam, Sprites, Vercel, E2B, Boat and Daytona clients.
 *
 * ```ts
 * create({ sandboxId, operationId }) // → the id of one new VM labelled with sandboxId, the same one when replayed and the provider has a create key
 * destroyLeaks({ sandboxId, keep }) // → no VM labelled with sandboxId but keep; every other VM as it was
 * destroy(externalId) // → the VM gone; succeeds when it already was
 * pause(externalId); resume({ externalId }) // → paused, then running under externalId; again succeeds, no second VM
 * state(externalId) // → the provider's state in sbx's words; none once gone
 * labelledSandboxes // → every VM carrying the label, another install's included
 * ```
 *
 * What does a create leave when its answer is lost and the workflow replays it? Where the provider
 * has a create key (Boat's, Superserve's and InstaBox's Idempotency-Key, Sail's `external_id`,
 * Beam's `request_id`,
 * Sprites', Vercel's and Daytona's unique names) the replay answers the VM the first request started. E2B has
 * none, so the replay starts a second VM that no answer names. Only its label finds it again: the
 * workflow's `DestroyLeaks` removes every VM labelled with the sandbox except the one it recorded,
 * and must leave alone a VM labelled for another sandbox, or for a sandbox of another install that
 * shares the provider account.
 *
 * Three parts make this so. The label is `sbx: <sandbox id>` in whatever the provider keeps
 * (labels, metadata, a name). The create key is the operation id, which a replay repeats and a later
 * operation never does. The settled state is what the workflow waits for between steps: a client
 * never waits for a VM itself, so a pause answers while the provider is still saving it.
 *
 * The laws, each with its source in its property: one VM per create (the create key, or one leftover
 * per lost try without one, which destroyLeaks takes); destroyLeaks removes exactly the leaks;
 * destroy removes the VM, and a gone one succeeds; pause and resume land without a second VM;
 * state() reads the provider's state in sbx's words; labelledSandboxes lists every labelled VM; and
 * a refused request fails the call as documented (401 `unauthorized` and the key marked, 5xx
 * `unavailable` and retryable, 400 `rejected`). A break shows as a VM left running and billed, a
 * VM of someone else's destroyed, or a step the workflow parks as failed when trying again would
 * have helped.
 *
 * The model is the table of VMs sbx knows the id of, by the step that made them (a negative origin
 * for a VM there before the history), each with its label and its state in sbx's words, plus a bound
 * on the VMs each create may leave unnamed. Each fake keeps the provider's table in the provider's
 * own words, as its documentation describes the calls the client sends, and is driven over a fake
 * HTTP client on a test clock. A history seeds VMs (sbx's two sandboxes', another install's, a
 * person's), then runs creates, pauses, resumes, destroys, destroyLeaks, reads and the provider's
 * own moves to any documented state; each call first runs its tries, each cut at one request (the
 * request delivered and every answer from it on lost, or a 503 before the provider acts), then once
 * cleanly, as a replay. The driver observes each try's outcome, the clean answer and the provider's
 * table after the step; the check compares the VMs sbx knows by id and counts the unknown ones of
 * each create against its bound. Constructed histories reach each edge on every provider.
 *
 * Limits: a resume into a new VM (Modal) and the clients over gRPC (Modal, boxd) are not driven; a
 * fake reads its provider's documentation, so where that is silent (how long a deleted VM still
 * lists, the order of a list) the fake picks the plain reading; a 403, 404, 409 or 429 means
 * different things at each provider and is judged only where the lifecycle laws reach it; a pause or
 * resume of a VM still starting, pausing or failed is not generated, since the workflow waits first.
 */
import { defaultBudget } from "@distilled.cloud/core/retry";
import { OperationId, SandboxId } from "@sbx/contract";
import { makeProviderClient } from "@sbx/server/connection/provider/makeProviderClient";
import type {
  ProviderClient,
  ProviderSandboxState,
} from "@sbx/server/connection/provider/ProviderClient";
import { differs, type Observation, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as fc from "fast-check";

import {
  type Cut,
  fakeHttpClient,
  type FakeVm,
  type ProviderSpec,
  runOnTestClock,
  type Transport,
} from "./providers-harness.ts";
import { providersBeam } from "./providers-beam.ts";
import { providersBoat } from "./providers-boat.ts";
import { providersDaytona } from "./providers-daytona.ts";
import { providersE2b } from "./providers-e2b.ts";
import { providersInstabox } from "./providers-instabox.ts";
import { providersSailboxes } from "./providers-sailboxes.ts";
import { providersSprites } from "./providers-sprites.ts";
import { providersVercel } from "./providers-vercel.ts";
import { providersSuperserve } from "./providers-superserve.ts";

const PROVIDER_NAMES = [
  "superserve",
  "instabox",
  "sailboxes",
  "beam",
  "sprites",
  "vercel",
  "e2b",
  "boat",
  "daytona",
] as const;
type ProviderName = (typeof PROVIDER_NAMES)[number];
const PROVIDERS: { readonly [Name in ProviderName]: ProviderSpec } = {
  superserve: providersSuperserve,
  instabox: providersInstabox,
  sailboxes: providersSailboxes,
  beam: providersBeam,
  sprites: providersSprites,
  vercel: providersVercel,
  e2b: providersE2b,
  boat: providersBoat,
  daytona: providersDaytona,
};

/** sbx's two sandboxes in a history; their ids differ in their last eight characters too. */
const SANDBOX_IDS = [
  Schema.decodeSync(SandboxId)("sandbox_01kq7m3v2c9d8e7f6g5h4j3k2a"),
  Schema.decodeSync(SandboxId)("sandbox_01kq7m3v2c9d8e7f6g5h4j3k2z"),
] as const;
/** A label another install sharing the provider account gave its VM. */
const OTHER_INSTALL = "sandbox_01kq7m3v2c9d8e7f6g5h4j3kxx";

const operationIdOf = (stepIndex: number) =>
  Schema.decodeSync(OperationId)(
    `operation_01kq7m3v2c9d8e7f6g5h4j${String(stepIndex).padStart(4, "0")}`,
  );

/** The origin of a VM no provider ever had, which a destroy or a read may still name. */
const NEVER_EXISTED = -100;

// ---------------------------------------------------------------------------------------------
// Histories: the provider, the VMs it holds before sbx acts, and what sbx and the provider do.
// ---------------------------------------------------------------------------------------------

const cut = fc.record({
  kind: fc.constantFrom("lost", "refused"),
  at: fc.integer({ min: 1, max: 4 }),
});
const tries = fc.array(cut, { maxLength: 2 });
const sandboxIndex = fc.constantFrom(0, 1);
const target = fc.nat(7);

const step = fc.oneof(
  fc.record({ act: fc.constant("create"), sandbox: sandboxIndex, tries, abandoned: fc.boolean() }),
  fc.record({ act: fc.constant("pause"), target, tries }),
  fc.record({ act: fc.constant("resume"), target, tries }),
  fc.record({ act: fc.constant("destroy"), target, tries }),
  fc.record({
    act: fc.constant("destroyLeaks"),
    sandbox: sandboxIndex,
    keep: fc.option(target),
    tries,
  }),
  fc.record({ act: fc.constant("state"), target }),
  fc.record({ act: fc.constant("labelled") }),
  fc.record({ act: fc.constant("moves"), target, native: fc.nat(31) }),
);

const OWNERS = ["first sandbox", "second sandbox", "another install", "a person"] as const;
const seededVm = fc.record({ owner: fc.constantFrom(...OWNERS), paused: fc.boolean() });

const histories = fc.record({
  provider: fc.constantFrom(...PROVIDER_NAMES),
  seeds: fc.array(seededVm, { maxLength: 4 }),
  steps: fc.array(step, { minLength: 1, maxLength: 48 }),
});
type History = typeof histories extends fc.Arbitrary<infer Generated> ? Generated : never;
type Attempt = History["steps"][number] extends infer Generated
  ? Generated extends { readonly tries: ReadonlyArray<infer One> }
    ? One
    : never
  : never;

// ---------------------------------------------------------------------------------------------
// The plan: each step's target resolved to a VM, named by its origin.
// ---------------------------------------------------------------------------------------------

type PlannedStep =
  | {
      readonly act: "create";
      readonly sandboxId: SandboxId;
      readonly tries: ReadonlyArray<Attempt>;
      readonly abandoned: boolean;
    }
  | {
      readonly act: "pause" | "resume" | "destroy";
      readonly origin: number;
      readonly tries: ReadonlyArray<Attempt>;
    }
  | {
      readonly act: "destroyLeaks";
      readonly sandboxId: SandboxId;
      readonly keep: number | null;
      readonly tries: ReadonlyArray<Attempt>;
    }
  | { readonly act: "state"; readonly origin: number }
  | { readonly act: "labelled" }
  | { readonly act: "moves"; readonly origin: number; readonly native: string };

type SeedPlan = {
  readonly origin: number;
  readonly label: string | null;
  readonly paused: boolean;
};

type Plan = {
  readonly provider: ProviderName;
  readonly seeds: ReadonlyArray<SeedPlan>;
  readonly steps: ReadonlyArray<PlannedStep>;
};

// ---------------------------------------------------------------------------------------------
// The model: the provider's VM table as each call must leave it.
// ---------------------------------------------------------------------------------------------

/** A VM sbx knows the id of: there before the history, or the one a create answered. */
type ModelVm = {
  readonly label: string | null;
  readonly state: ProviderSandboxState | "gone";
  /** One of sbx's sandboxes' VMs in this history, which sbx may act on. */
  readonly mine: boolean;
};

/** VMs a create may leave that sbx doesn't know the id of: at most `most`, by the create's step. */
type Leftover = {
  readonly sandboxId: SandboxId;
  readonly most: number;
};

type ModelTable = {
  readonly vms: ReadonlyMap<number, ModelVm>;
  readonly leftovers: ReadonlyMap<number, Leftover>;
};

const labelOf = (owner: (typeof OWNERS)[number]) => {
  if (owner === "first sandbox") return SANDBOX_IDS[0];
  if (owner === "second sandbox") return SANDBOX_IDS[1];
  if (owner === "another install") return OTHER_INSTALL;
  return null;
};

const initialTable = (seeds: ReadonlyArray<SeedPlan>): ModelTable => {
  const vms = new Map<number, ModelVm>();
  for (const seed of seeds) {
    let state: ProviderSandboxState = "running";
    if (seed.paused) state = "paused";
    const mine = SANDBOX_IDS.some((sandboxId) => sandboxId === seed.label);
    vms.set(seed.origin, { label: seed.label, state, mine });
  }
  vms.set(NEVER_EXISTED, { label: null, state: "gone", mine: true });
  return { vms, leftovers: new Map() };
};

/** What the workflow waits for before its next step: a VM still starting runs, one pausing is paused. */
const settled = (state: ModelVm["state"]): ModelVm["state"] => {
  if (state === "starting") return "running";
  if (state === "pausing") return "paused";
  return state;
};

const ACTIONS = ["create", "pause", "resume", "destroy", "destroyLeaks"] as const;
const isAction = Schema.is(Schema.Literals(ACTIONS));

/** The step function: each rule is one sentence of the contract (see the law block). */
const afterStep = (
  providerSpec: ProviderSpec,
  modelTable: ModelTable,
  stepIndex: number,
  plannedStep: PlannedStep,
): ModelTable => {
  const vms = new Map(modelTable.vms);
  const leftovers = new Map(modelTable.leftovers);
  const set = (origin: number, state: ModelVm["state"]) => {
    const vm = vms.get(origin);
    if (vm !== undefined) vms.set(origin, { ...vm, state });
  };
  switch (plannedStep.act) {
    case "create": {
      if (!plannedStep.abandoned) {
        vms.set(stepIndex, { label: plannedStep.sandboxId, state: "running", mine: true });
      }
      let most = plannedStep.tries.length;
      if (providerSpec.createKey) most = Number(plannedStep.abandoned);
      if (most > 0) leftovers.set(stepIndex, { sandboxId: plannedStep.sandboxId, most });
      break;
    }
    case "pause":
      set(plannedStep.origin, "paused");
      break;
    case "resume":
      set(plannedStep.origin, "running");
      break;
    case "destroy":
      set(plannedStep.origin, "gone");
      break;
    case "destroyLeaks":
      for (const [origin, vm] of vms) {
        if (vm.label === plannedStep.sandboxId && origin !== plannedStep.keep) set(origin, "gone");
      }
      for (const [origin, leftover] of leftovers) {
        if (leftover.sandboxId === plannedStep.sandboxId) leftovers.delete(origin);
      }
      break;
    case "moves":
      set(plannedStep.origin, providerSpec.states[plannedStep.native] ?? "gone");
      break;
    case "state":
    case "labelled":
      break;
  }
  if (!isAction(plannedStep.act)) return { vms, leftovers };
  for (const [origin, vm] of vms) vms.set(origin, { ...vm, state: settled(vm.state) });
  return { vms, leftovers };
};

const live = (modelVm: ModelVm) => modelVm.state !== "gone";

const pick = <A>(candidates: ReadonlyArray<A>, index: number) =>
  candidates[index % candidates.length];

const resolve = (history: History): Plan => {
  const spec = PROVIDERS[history.provider];
  const seeds = history.seeds.map((seed, index): SeedPlan => ({
    origin: -1 - index,
    label: labelOf(seed.owner),
    paused: seed.paused,
  }));
  let table = initialTable(seeds);
  const steps: Array<PlannedStep> = [];
  const natives = [...Object.keys(spec.states), ...spec.gone];
  for (const generated of history.steps) {
    const mine = [...table.vms].filter(([, vm]) => vm.mine);
    const mineLive = mine.filter(([origin, vm]) => live(vm) && origin !== NEVER_EXISTED);
    const settledMine = mineLive.filter(
      ([, vm]) => vm.state === "running" || vm.state === "paused",
    );
    let planned: PlannedStep | undefined = undefined;
    switch (generated.act) {
      case "create":
        planned = {
          act: "create",
          sandboxId: SANDBOX_IDS[generated.sandbox],
          tries: generated.tries,
          abandoned: generated.abandoned && generated.tries.length > 0,
        };
        break;
      case "pause":
      case "resume": {
        const chosen = pick(settledMine, generated.target);
        if (chosen !== undefined) {
          planned = { act: generated.act, origin: chosen[0], tries: generated.tries };
        }
        break;
      }
      case "destroy": {
        const chosen = pick(mine, generated.target);
        if (chosen !== undefined)
          planned = { act: "destroy", origin: chosen[0], tries: generated.tries };
        break;
      }
      case "destroyLeaks": {
        const sandboxId = SANDBOX_IDS[generated.sandbox];
        const kept = mineLive.filter(([, vm]) => vm.label === sandboxId);
        let keep: number | null = null;
        if (generated.keep !== null) keep = pick(kept, generated.keep)?.[0] ?? null;
        planned = { act: "destroyLeaks", sandboxId, keep, tries: generated.tries };
        break;
      }
      case "state": {
        const chosen = pick(mine, generated.target);
        if (chosen !== undefined) planned = { act: "state", origin: chosen[0] };
        break;
      }
      case "labelled":
        planned = { act: "labelled" };
        break;
      case "moves": {
        const chosen = pick(mineLive, generated.target);
        const native = pick(natives, generated.native);
        if (chosen !== undefined && native !== undefined) {
          planned = { act: "moves", origin: chosen[0], native };
        }
        break;
      }
    }
    if (planned === undefined) continue;
    table = afterStep(spec, table, steps.length, planned);
    steps.push(planned);
  }
  return { provider: history.provider, seeds, steps };
};

/** The table the model owes after each step. */
const model = (plan: Plan): ReadonlyArray<ModelTable> => {
  const spec = PROVIDERS[plan.provider];
  let table = initialTable(plan.seeds);
  return plan.steps.map((planned, stepIndex) => {
    table = afterStep(spec, table, stepIndex, planned);
    return table;
  });
};

// ---------------------------------------------------------------------------------------------
// The driver: one provider client over a fake of the provider's API, on a test clock.
// ---------------------------------------------------------------------------------------------

type CallOutcome = {
  readonly ok: boolean;
  readonly answer: string | null | ReadonlyArray<string>;
  readonly failure: string | null;
  readonly retryable: boolean | null;
};

const outcomeOf = (
  exit: Exit.Exit<
    string | null | ReadonlyArray<string>,
    { readonly failure: string; readonly retryable: boolean }
  >,
): CallOutcome => {
  if (Exit.isSuccess(exit)) return { ok: true, answer: exit.value, failure: null, retryable: null };
  const callError = Cause.findErrorOption(exit.cause);
  if (Option.isNone(callError)) {
    return { ok: false, answer: Cause.pretty(exit.cause), failure: "defect", retryable: null };
  }
  return {
    ok: false,
    answer: null,
    failure: callError.value.failure,
    retryable: callError.value.retryable,
  };
};

/** Lets the fake's answers, which arrive as promises, come in, then moves the test clock on. */
const nextTurn = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void));
});

const awaitCall = Effect.fnUntraced(function* <A, E>(
  call: Effect.Effect<A, E>,
  transport: Transport,
) {
  const fiber = yield* Effect.forkChild(Effect.exit(call));
  let seen = -1;
  for (let turn = 0; turn < 5_000; turn += 1) {
    yield* nextTurn;
    yield* nextTurn;
    const exit = fiber.pollUnsafe();
    if (exit !== undefined) return yield* Fiber.join(fiber);
    if (transport.requests === seen) yield* TestClock.adjust(Duration.seconds(1));
    seen = transport.requests;
  }
  return yield* Fiber.join(fiber);
});

const labelledAnswer = (
  labelled: ReadonlyArray<{ readonly sandboxId: string; readonly externalId: string }>,
) => labelled.map(({ sandboxId, externalId }) => `${sandboxId} ${externalId}`).toSorted();

const callOf = (
  providerClient: ProviderClient,
  plannedStep: PlannedStep,
  handles: ReadonlyMap<number, string>,
  stepIndex: number,
): Effect.Effect<
  string | null | ReadonlyArray<string>,
  { readonly failure: string; readonly retryable: boolean }
> | null => {
  const handleOf = (origin: number) => handles.get(origin) ?? "";
  switch (plannedStep.act) {
    case "create":
      return providerClient.create({
        sandboxId: plannedStep.sandboxId,
        operationId: operationIdOf(stepIndex),
        image: PROVIDERS_IMAGE.get(providerClient.providerId) ?? "",
        size: "small",
      });
    case "pause":
      return providerClient.pause(handleOf(plannedStep.origin)).pipe(Effect.as(null));
    case "resume":
      return providerClient.resume({
        externalId: handleOf(plannedStep.origin),
        operationId: operationIdOf(stepIndex),
      });
    case "destroy":
      return providerClient.destroy(handleOf(plannedStep.origin)).pipe(Effect.as(null));
    case "destroyLeaks": {
      if (plannedStep.keep === null) {
        return providerClient
          .destroyLeaks({ sandboxId: plannedStep.sandboxId })
          .pipe(Effect.as(null));
      }
      return providerClient
        .destroyLeaks({ sandboxId: plannedStep.sandboxId, keep: handleOf(plannedStep.keep) })
        .pipe(Effect.as(null));
    }
    case "state":
      return providerClient.state(handleOf(plannedStep.origin)).pipe(Effect.map(Option.getOrNull));
    case "labelled":
      return providerClient.labelledSandboxes.pipe(Effect.map(labelledAnswer));
    case "moves":
      return null;
  }
};

const PROVIDERS_IMAGE = new Map(
  Object.values(PROVIDERS).map((spec) => [spec.providerId, spec.image]),
);

const triesOf = (plannedStep: PlannedStep): ReadonlyArray<Attempt> => {
  if ("tries" in plannedStep) return plannedStep.tries;
  return [];
};

const cutOf = (attempt: Attempt): Cut => {
  if (attempt.kind === "lost") return { kind: "lost", at: attempt.at };
  return { kind: "answers", at: attempt.at, status: 503 };
};

type TableEntry = {
  readonly externalId: string;
  readonly origin: number;
  readonly label: string | null;
  readonly native: string;
};

const tableOf = (
  providerSpec: ProviderSpec,
  vms: ReadonlyArray<FakeVm>,
): ReadonlyArray<TableEntry> =>
  vms
    .filter((vm) => !providerSpec.gone.includes(vm.native))
    .map(({ externalId, origin, label, native }) => ({ externalId, origin, label, native }))
    .toSorted((left, right) => left.externalId.localeCompare(right.externalId));

const driver = async (
  plan: Plan,
  observe: (checkpoint: string, value: object | string | null) => void,
) => {
  // distilled's SDKs share one retry budget per process, which a run's refused requests would
  // otherwise spend for the runs after it.
  defaultBudget.reset();
  const spec = PROVIDERS[plan.provider];
  const world = { step: -1 };
  const fake = spec.makeFake(world);
  const handles = new Map<number, string>([[NEVER_EXISTED, spec.neverExisted]]);
  const seedIds = plan.seeds.map((seed) => {
    let native = spec.running;
    if (seed.paused) native = spec.paused;
    const externalId = fake.seed({ label: seed.label, native, origin: seed.origin });
    handles.set(seed.origin, externalId);
    return [seed.origin, externalId] as const;
  });
  observe("seeds", seedIds);
  const transport: Transport = { cut: null, requests: 0, budget: 200 };
  await runOnTestClock(
    Effect.gen(function* () {
      const circuitBreaker = yield* CircuitBreaker.make({
        tripPolicy: CircuitBreaker.consecutive(1_000),
        openDuration: Duration.seconds(1),
      });
      const client = makeProviderClient(spec.providerId, {
        apiKey: Redacted.make(spec.apiKey),
        apiUrl: null,
        settings: spec.settings,
        httpClient: fakeHttpClient(fake, transport),
        callGuards: { circuitBreaker, circuitKey: plan.provider, whenUnauthorized: Effect.void },
      });
      for (const [stepIndex, planned] of plan.steps.entries()) {
        world.step = stepIndex;
        const call = callOf(client, planned, handles, stepIndex);
        if (call !== null) {
          const outcomes: Array<CallOutcome> = [];
          for (const attempt of triesOf(planned)) {
            transport.cut = cutOf(attempt);
            transport.requests = 0;
            outcomes.push(outcomeOf(yield* awaitCall(call, transport)));
          }
          observe(`step ${stepIndex} tries`, outcomes);
          if (planned.act !== "create" || !planned.abandoned) {
            transport.cut = null;
            transport.requests = 0;
            const answered = outcomeOf(yield* awaitCall(call, transport));
            observe(`step ${stepIndex} answer`, answered);
            if (planned.act === "create" && answered.ok && typeof answered.answer === "string") {
              handles.set(stepIndex, answered.answer);
            }
          }
        }
        if (planned.act === "moves")
          fake.setNative(handles.get(planned.origin) ?? "", planned.native);
        if (isAction(planned.act)) fake.settle();
        observe(`step ${stepIndex} table`, tableOf(spec, fake.vms()));
      }
    }),
  );
};

// ---------------------------------------------------------------------------------------------
// The check: each law judges the steps of its calls.
// ---------------------------------------------------------------------------------------------

const TableEntries = Schema.Array(
  Schema.Struct({
    externalId: Schema.String,
    origin: Schema.Finite,
    label: Schema.NullOr(Schema.String),
    native: Schema.String,
  }),
);
const Outcome = Schema.Struct({
  ok: Schema.Boolean,
  answer: Schema.Union([Schema.String, Schema.Null, Schema.Array(Schema.String)]),
  failure: Schema.NullOr(Schema.String),
  retryable: Schema.NullOr(Schema.Boolean),
});
const Seeds = Schema.Array(Schema.Tuple([Schema.Finite, Schema.String]));

const observed = <A>(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  schema: Schema.Codec<A>,
) => {
  const observation = observations.find((candidate) => candidate.checkpoint === checkpoint);
  if (observation === undefined) return Option.none<A>();
  return Schema.decodeUnknownOption(schema)(observation.value);
};

const LAWS = {
  create: "one VM per create",
  destroyLeaks: "destroyLeaks removes exactly the leaks",
  destroy: "destroy removes the VM, and a gone one succeeds",
  pause: "pause and resume land without a second VM",
  resume: "pause and resume land without a second VM",
  state: "state() reads the provider's state in sbx's words",
  moves: "state() reads the provider's state in sbx's words",
  labelled: "labelledSandboxes lists every labelled VM",
} as const;
type Act = keyof typeof LAWS;

const observedVm = (providerSpec: ProviderSpec, entry: TableEntry | undefined) => {
  if (entry === undefined) return "gone";
  return { label: entry.label, state: providerSpec.states[entry.native] ?? entry.native };
};

const owedVm = (modelVm: ModelVm) => {
  if (modelVm.state === "gone") return "gone";
  return { label: modelVm.label, state: modelVm.state };
};

/** The labelled VMs in the provider's table, as `labelledSandboxes` owes them. */
const labelledIn = (entries: ReadonlyArray<TableEntry>) =>
  labelledAnswer(
    entries.flatMap(({ label, externalId }) => {
      if (label === null) return [];
      return [{ sandboxId: label, externalId }];
    }),
  );

/** Compares the provider's table after a step with the table the model owes. */
const tableVerdict = (
  providerSpec: ProviderSpec,
  law: string,
  checkpoint: string,
  entries: ReadonlyArray<TableEntry>,
  owedModelTable: ModelTable,
  handles: ReadonlyMap<number, string>,
): Verdict | undefined => {
  const known = new Set(handles.values());
  for (const [origin, vm] of owedModelTable.vms) {
    if (origin === NEVER_EXISTED) continue;
    const externalId = handles.get(origin);
    if (externalId === undefined) continue;
    const entry = entries.find((candidate) => candidate.externalId === externalId);
    const verdict = differs(
      checkpoint,
      law,
      { origin, vm: observedVm(providerSpec, entry) },
      { origin, vm: owedVm(vm) },
    );
    if (verdict !== undefined) return verdict;
  }
  const unknown = entries.filter((entry) => !known.has(entry.externalId));
  const byOrigin = new Map<number, Array<TableEntry>>();
  for (const entry of unknown)
    byOrigin.set(entry.origin, [...(byOrigin.get(entry.origin) ?? []), entry]);
  for (const [origin, extra] of byOrigin) {
    const leftover = owedModelTable.leftovers.get(origin);
    const allowed = Math.min(leftover?.most ?? 0, extra.length);
    const verdict = differs(
      checkpoint,
      law,
      {
        origin,
        unknownVms: extra.length,
        labels: extra.map(({ label }) => label === null || label === leftover?.sandboxId),
      },
      { origin, unknownVms: allowed, labels: extra.map(() => true) },
      "the provider holds a VM sbx doesn't know of that no lost create explains",
    );
    if (verdict !== undefined) return verdict;
  }
  return undefined;
};

const checkLaw =
  (acts: ReadonlyArray<Act>) =>
  (
    plan: Plan,
    observations: ReadonlyArray<Observation>,
    owed: ReadonlyArray<ModelTable>,
  ): Verdict => {
    const spec = PROVIDERS[plan.provider];
    const handles = new Map<number, string>([[NEVER_EXISTED, spec.neverExisted]]);
    for (const [origin, externalId] of Option.getOrElse(
      observed(observations, "seeds", Seeds),
      () => [],
    )) {
      handles.set(origin, externalId);
    }
    for (const [stepIndex, planned] of plan.steps.entries()) {
      const owedTable = owed[stepIndex];
      if (owedTable === undefined) return pass;
      const judged = acts.includes(planned.act);
      const law = LAWS[planned.act];
      const triesSeen = observed(observations, `step ${stepIndex} tries`, Schema.Array(Outcome));
      if (judged && Option.isSome(triesSeen)) {
        for (const callOutcome of triesSeen.value) {
          const verdict = differs(
            `step ${stepIndex} tries`,
            law,
            {
              failedForGood: !callOutcome.ok && callOutcome.retryable !== true,
              failure: callOutcome.failure,
            },
            { failedForGood: false, failure: callOutcome.failure },
            "a call cut off by a lost answer or a 503 failed as not retryable",
          );
          if (verdict !== undefined) return verdict;
        }
      }
      const answered = observed(observations, `step ${stepIndex} answer`, Outcome);
      const entries = observed(observations, `step ${stepIndex} table`, TableEntries);
      if (Option.isNone(entries)) return pass;
      if (
        Option.isSome(answered) &&
        planned.act === "create" &&
        answered.value.ok &&
        typeof answered.value.answer === "string"
      ) {
        handles.set(stepIndex, answered.value.answer);
      }
      if (!judged) continue;
      if (Option.isSome(answered)) {
        const verdict = answerVerdict(
          law,
          stepIndex,
          planned,
          answered.value,
          entries.value,
          owed,
          handles,
        );
        if (verdict !== undefined) return verdict;
      }
      const verdict = tableVerdict(
        spec,
        law,
        `step ${stepIndex} table`,
        entries.value,
        owedTable,
        handles,
      );
      if (verdict !== undefined) return verdict;
    }
    return pass;
  };

const answerVerdict = (
  law: string,
  stepIndex: number,
  plannedStep: PlannedStep,
  callOutcome: CallOutcome,
  entries: ReadonlyArray<TableEntry>,
  owed: ReadonlyArray<ModelTable>,
  handles: ReadonlyMap<number, string>,
): Verdict | undefined => {
  const checkpoint = `step ${stepIndex} answer`;
  const failed = differs(
    checkpoint,
    law,
    { ok: callOutcome.ok, failure: callOutcome.failure },
    { ok: true, failure: null },
    "the call failed",
  );
  if (failed !== undefined) return failed;
  switch (plannedStep.act) {
    case "create": {
      const entry = entries.find((candidate) => candidate.externalId === callOutcome.answer);
      return differs(
        checkpoint,
        law,
        { origin: entry?.origin ?? null, label: entry?.label ?? null },
        { origin: stepIndex, label: plannedStep.sandboxId },
        "a create callOutcome a VM other than the one it started for the sandbox",
      );
    }
    case "resume":
      return differs(
        checkpoint,
        law,
        callOutcome.answer,
        handles.get(plannedStep.origin) ?? null,
        "resume callOutcome another id",
      );
    case "state": {
      const before = owed[stepIndex - 1] ?? initialTable([]);
      const vm = (owed[stepIndex] ?? before).vms.get(plannedStep.origin);
      let state: string | null = null;
      if (vm !== undefined && vm.state !== "gone") state = vm.state;
      return differs(checkpoint, law, callOutcome.answer, state);
    }
    case "labelled":
      return differs(checkpoint, law, callOutcome.answer, labelledIn(entries));
    case "pause":
    case "destroy":
    case "destroyLeaks":
    case "moves":
      return undefined;
  }
};

// ---------------------------------------------------------------------------------------------
// Reach: the states each law needs, read off the plan, the model and the trace.
// ---------------------------------------------------------------------------------------------

const STATES = {
  replayedCreate: "a create replayed after a lost answer",
  abandonedCreateCleaned: "an abandoned create's VM met by destroyLeaks",
  leaksBesideOthers: "destroyLeaks beside VMs it must keep",
  goneDestroyed: "destroy of a VM that is gone",
  pausedPaused: "pause of a paused VM",
  runningResumed: "resume of a running VM",
  movedRead: "state() of a VM the provider moved",
  failedLeak: "destroyLeaks of a failed VM",
  goingListed: "labelledSandboxes beside a VM the provider is removing",
} as const;

const reached = (
  plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: ReadonlyArray<ModelTable>,
) => {
  const states = new Set<string>();
  const before = (stepIndex: number) => owed[stepIndex - 1] ?? initialTable(plan.seeds);
  for (const [stepIndex, planned] of plan.steps.entries()) {
    const tableBefore = before(stepIndex);
    const triesSeen = Option.getOrElse(
      observed(trace, `step ${stepIndex} tries`, Schema.Array(Outcome)),
      () => [],
    );
    const cutOff = triesSeen.some((callOutcome) => !callOutcome.ok);
    if (planned.act === "create" && !planned.abandoned && cutOff) states.add(STATES.replayedCreate);
    if (planned.act === "create" && planned.abandoned && cutOff) {
      const cleaned = plan.steps
        .slice(stepIndex + 1)
        .some((later) => later.act === "destroyLeaks" && later.sandboxId === planned.sandboxId);
      if (cleaned) states.add(STATES.abandonedCreateCleaned);
    }
    if (planned.act === "destroyLeaks") {
      const vms = [...tableBefore.vms].filter(
        ([origin, vm]) => live(vm) && origin !== NEVER_EXISTED,
      );
      const leak = vms.some(
        ([origin, vm]) => vm.label === planned.sandboxId && origin !== planned.keep,
      );
      const others = vms.some(([, vm]) => vm.label !== planned.sandboxId);
      if (leak && others && planned.keep !== null) states.add(STATES.leaksBesideOthers);
      const failedLeak = vms.some(
        ([origin, vm]) =>
          vm.label === planned.sandboxId && origin !== planned.keep && vm.state === "failed",
      );
      if (failedLeak) states.add(STATES.failedLeak);
    }
    let targetBefore: ModelVm | undefined = undefined;
    if ("origin" in planned) targetBefore = tableBefore.vms.get(planned.origin);
    if (planned.act === "destroy" && targetBefore?.state === "gone")
      states.add(STATES.goneDestroyed);
    if (planned.act === "pause" && targetBefore?.state === "paused")
      states.add(STATES.pausedPaused);
    if (planned.act === "resume" && targetBefore?.state === "running")
      states.add(STATES.runningResumed);
    const previous = plan.steps[stepIndex - 1];
    const going = [...tableBefore.vms].some(
      ([origin, vm]) => origin !== NEVER_EXISTED && vm.state === "gone" && vm.label !== null,
    );
    if (planned.act === "labelled" && previous?.act === "moves" && going) {
      states.add(STATES.goingListed);
    }
    if (
      planned.act === "state" &&
      previous?.act === "moves" &&
      previous.origin === planned.origin
    ) {
      states.add(STATES.movedRead);
    }
  }
  return states;
};

// ---------------------------------------------------------------------------------------------
// Constructed histories: each edge, on every provider.
// ---------------------------------------------------------------------------------------------

type GeneratedStep = History["steps"][number];

const lost = (at: number): Attempt => ({ kind: "lost", at });
const refused = (at: number): Attempt => ({ kind: "refused", at });

/** At most this many provider states in one history, so it stays within the grammar's length. */
const STATES_PER_HISTORY = 10;

/**
 * Every provider state from `first` on, as many as one history holds, each read, then paused and
 * resumed from where the provider left it; then a gone state read and the VM destroyed.
 */
const everyStateSteps = (providerName: ProviderName, first: number): Array<GeneratedStep> => {
  const spec = PROVIDERS[providerName];
  const natives = Object.keys(spec.states);
  const indexes = natives.map((_, native) => native).slice(first, first + STATES_PER_HISTORY);
  return [
    { act: "create", sandbox: 0, tries: [], abandoned: false },
    ...indexes.flatMap((native): ReadonlyArray<GeneratedStep> => [
      { act: "moves", target: 0, native },
      { act: "state", target: 1 },
      { act: "pause", target: 0, tries: [] },
      { act: "resume", target: 0, tries: [] },
    ]),
    { act: "moves", target: 0, native: natives.length },
    { act: "state", target: 1 },
    { act: "destroy", target: 1, tries: [] },
  ];
};

const constructedFor = (providerName: ProviderName) => [
  {
    name: `${providerName}: a create's answer lost, then replayed`,
    enters: [STATES.replayedCreate],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [lost(1)], abandoned: false },
        { act: "create", sandbox: 1, tries: [lost(2), refused(1)], abandoned: false },
        { act: "create", sandbox: 0, tries: [lost(3), lost(4)], abandoned: false },
        { act: "labelled" },
      ],
    }),
  },
  {
    name: `${providerName}: abandoned creates, then destroyLeaks`,
    enters: [STATES.abandonedCreateCleaned],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [lost(1)], abandoned: true },
        { act: "create", sandbox: 0, tries: [lost(2), lost(3)], abandoned: true },
        { act: "create", sandbox: 1, tries: [lost(1)], abandoned: true },
        { act: "labelled" },
        { act: "destroyLeaks", sandbox: 0, keep: null, tries: [lost(1)] },
        { act: "labelled" },
      ],
    }),
  },
  {
    name: `${providerName}: destroyLeaks beside another sandbox's, another install's and a person's VMs`,
    enters: [STATES.leaksBesideOthers],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [
        { owner: "first sandbox", paused: false },
        { owner: "second sandbox", paused: true },
        { owner: "another install", paused: false },
        { owner: "a person", paused: false },
      ],
      steps: [
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "destroyLeaks", sandbox: 0, keep: 1, tries: [lost(2)] },
        { act: "labelled" },
      ],
    }),
  },
  {
    name: `${providerName}: destroy twice, and a VM that never existed`,
    enters: [STATES.goneDestroyed],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "destroy", target: 1, tries: [lost(1)] },
        { act: "destroy", target: 1, tries: [] },
        { act: "destroy", target: 0, tries: [] },
        { act: "state", target: 1 },
        { act: "state", target: 0 },
      ],
    }),
  },
  ...goneNatives(providerName).map((native) => ({
    name: `${providerName}: a VM the provider is removing, listed and read`,
    enters: [STATES.goingListed],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "moves", target: 0, native },
        { act: "labelled" },
        { act: "state", target: 1 },
        { act: "destroyLeaks", sandbox: 0, keep: null, tries: [] },
      ],
    }),
  })),
  ...failedNatives(providerName).map((native) => ({
    name: `${providerName}: a failed VM listed, then destroyLeaks`,
    enters: [STATES.failedLeak],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "moves", target: 1, native },
        { act: "labelled" },
        { act: "destroyLeaks", sandbox: 0, keep: 0, tries: [] },
        { act: "labelled" },
      ],
    }),
  })),
  {
    name: `${providerName}: pause twice, resume twice`,
    enters: [STATES.pausedPaused, STATES.runningResumed],
    build: (baseHistory: History): History => ({
      ...baseHistory,
      provider: providerName,
      seeds: [],
      steps: [
        { act: "create", sandbox: 0, tries: [], abandoned: false },
        { act: "pause", target: 0, tries: [lost(1), lost(2)] },
        { act: "pause", target: 0, tries: [] },
        { act: "state", target: 1 },
        { act: "resume", target: 0, tries: [lost(1), lost(2)] },
        { act: "resume", target: 0, tries: [] },
        { act: "state", target: 1 },
      ],
    }),
  },
  ...Object.keys(PROVIDERS[providerName].states)
    .filter((_, native) => native % STATES_PER_HISTORY === 0)
    .map((_, part) => ({
      name: `${providerName}: every provider state read, then paused and resumed${partName(part)}`,
      enters: [STATES.movedRead],
      build: (baseHistory: History): History => ({
        ...baseHistory,
        provider: providerName,
        seeds: [],
        steps: everyStateSteps(providerName, part * STATES_PER_HISTORY),
      }),
    })),
];

/** The index of the provider's first state of a VM it is removing, if it has one. */
const goneNatives = (providerName: ProviderName) => {
  const spec = PROVIDERS[providerName];
  if (spec.gone.length === 0) return [];
  return [Object.keys(spec.states).length];
};

/** The first of the provider's states that reads as failed, if it has one. */
const failedNatives = (providerName: ProviderName) => {
  const native = Object.values(PROVIDERS[providerName].states).indexOf("failed");
  if (native < 0) return [];
  return [native];
};

const partName = (part: number) => {
  if (part === 0) return "";
  return `, part ${part + 1}`;
};

const CONSTRUCTED = PROVIDER_NAMES.flatMap(constructedFor);

// ---------------------------------------------------------------------------------------------
// Calibrations: a wrong answer each law must reject.
// ---------------------------------------------------------------------------------------------

const replaceObserved = <A>(
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  schema: Schema.Codec<A>,
  corrupt: (value: A) => A,
): ReadonlyArray<Observation> | undefined => {
  const value = observed(trace, checkpoint, schema);
  if (Option.isNone(value)) return undefined;
  return trace.map((observation) => {
    if (observation.checkpoint !== checkpoint) return observation;
    return { checkpoint, value: corrupt(value.value) };
  });
};

const calibrationHistory = (name: string) => ({ constructed: `superserve: ${name}` });

// ---------------------------------------------------------------------------------------------
// The laws
// ---------------------------------------------------------------------------------------------

const lifecycleHistories = {
  arbitrary: histories,
  runs: 40,
  fixedSeeds: [1],
  bases: 1,
  states: Object.values(STATES),
  constructed: CONSTRUCTED,
};

oracleProperty({
  id: "one VM per create",
  law: {
    statement:
      "For every create, retried with the same operation id after lost answers or 503s and then answered, the answer is a VM the create started for the sandbox, labelled with it, a later operation never answers an earlier one's, every cut-off try fails as retryable, and the provider holds no VM sbx doesn't know of beyond one per create whose answer never came (where the provider has a create key or a unique name) or one per lost try (where it has neither).",
    authority:
      "ProviderClient.ts, `create`: 'It carries the sandbox's label, so `destroyLeaks` can find it if its answer is lost. A retried create (same `operationId`) finds the one the first started where the provider has a create key or a unique name; one that has neither can start a second … A later operation never finds an earlier one's.' AGENTS.md, Workflows: 'every step must be safe to run again, because a crash replays the step that didn't finish'. The providers' create keys: Boat's, Superserve's and InstaBox's Idempotency-Key, Sail's external_id, Sprites' and Vercel's unique names; E2B's create takes none (their API references).",
    limits:
      "Creates start from an image the fake knows and at one size; a create the provider fails (a Sailbox that couldn't start) is not generated.",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["create"]),
  calibrations: [
    {
      name: "a replayed create leaves a second VM",
      law: "one VM per create",
      history: calibrationHistory("a create's answer lost, then replayed"),
      corrupt: (trace) =>
        replaceObserved(trace, "step 0 table", TableEntries, (entries) => [
          ...entries,
          { externalId: "a second VM", origin: 0, label: SANDBOX_IDS[0], native: "active" },
        ]),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

oracleProperty({
  id: "destroyLeaks removes exactly the leaks",
  law: {
    statement:
      "For every provider table and every sandbox, `destroyLeaks({ sandboxId, keep })`, retried after lost answers, leaves no VM labelled with the sandbox other than `keep` and none a lost create of the sandbox left, and leaves every other VM (`keep`, another sandbox's, another install's, a person's) as it was.",
    authority:
      "ProviderClient.ts, `destroyLeaks`: 'Destroys every provider sandbox with the sandbox's label except `keep`'; `create`: 'It carries the sandbox's label, so `destroyLeaks` can find it if its answer is lost'. AGENTS.md, Connection: 'a labelled VM the row doesn't point at is a leak, and `destroyLeaks` removes it'.",
    limits:
      "The two sandboxes' ids differ in their last eight characters, which Sprites names its VMs by. A person's VM never carries sbx's label or name.",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["destroyLeaks"]),
  calibrations: [
    {
      name: "destroyLeaks takes another install's VM",
      law: "destroyLeaks removes exactly the leaks",
      history: calibrationHistory(
        "destroyLeaks beside another sandbox's, another install's and a person's VMs",
      ),
      corrupt: (trace) =>
        replaceObserved(trace, "step 1 table", TableEntries, (entries) =>
          entries.filter(({ label }) => label !== OTHER_INSTALL),
        ),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

oracleProperty({
  id: "destroy removes the VM, and a gone one succeeds",
  law: {
    statement:
      "For every VM of sbx's, `destroy`, retried after lost answers, succeeds and leaves it gone and every other VM as it was; for a VM already gone, or one the provider never had, it succeeds and changes nothing.",
    authority:
      "ProviderClient.ts, `destroy`: 'Destroys the provider sandbox; one that is already gone succeeds.' AGENTS.md, Workflows: 'destroying a VM that is gone succeeds'.",
    limits: "A VM the provider is still deleting counts as gone.",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["destroy"]),
  calibrations: [
    {
      name: "destroying a gone VM fails as not found",
      law: "destroy removes the VM, and a gone one succeeds",
      history: calibrationHistory("destroy twice, and a VM that never existed"),
      corrupt: (trace) =>
        replaceObserved(trace, "step 2 answer", Outcome, () => ({
          ok: false,
          answer: null,
          failure: "not-found",
          retryable: false,
        })),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

oracleProperty({
  id: "pause and resume land without a second VM",
  law: {
    statement:
      "For every running or paused VM of sbx's, in any of the provider's states that read as running or paused, `pause` succeeds and leaves it paused once the provider settles, and `resume` succeeds, answers the VM's own id and leaves it running; each again on a VM already there succeeds; neither waits for the provider, starts a VM or changes another.",
    authority:
      "ProviderClient.ts, `pause`: 'Pausing a paused one succeeds'; `resume`: 'Brings a paused provider sandbox back and returns the id it runs under: its own, or a new labelled one where the provider restores the pause into a new provider sandbox'. AGENTS.md, Workflows: 'pause and resume skip the provider call when the VM is already there (a provider client never waits for a state itself: the operation's wait does)'.",
    limits:
      "Every driven provider resumes in place, so a resume into a new VM (Modal) is not driven. A pause or resume of a VM still starting, pausing or failed is not generated: the workflow waits for a settled state first.",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["pause", "resume"]),
  calibrations: [
    {
      name: "a resume answers another id",
      law: "pause and resume land without a second VM",
      history: calibrationHistory("pause twice, resume twice"),
      corrupt: (trace) =>
        replaceObserved(trace, "step 5 answer", Outcome, (callOutcome) => ({
          ...callOutcome,
          answer: "another VM",
        })),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

oracleProperty({
  id: "state() reads the provider's state in sbx's words",
  law: {
    statement:
      "For every VM of sbx's and every state its provider documents, `state()` answers the state that provider state means in sbx's words (starting, running, pausing, paused, failed), none for a VM that is gone or never existed, and changes nothing.",
    authority:
      "ProviderClient.ts, `ProviderSandboxStates`: '`starting` until it can be used; `pausing` while a pause is still saving it; `failed` when the provider says it is broken'; `state`: 'The provider sandbox's state, or none when it is gone'. Each provider's states from its API reference, as each fake's file quotes them.",
    limits:
      "A provider state the documentation doesn't list is not generated. The words a provider state maps to are the fake's reading of the provider's documentation.",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["state", "moves"]),
  calibrations: [
    {
      name: "a destroyed VM still reads as running",
      law: "state() reads the provider's state in sbx's words",
      history: calibrationHistory("destroy twice, and a VM that never existed"),
      corrupt: (trace) =>
        replaceObserved(trace, "step 4 answer", Outcome, (callOutcome) => ({
          ...callOutcome,
          answer: "running",
        })),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

oracleProperty({
  id: "labelledSandboxes lists every labelled VM",
  law: {
    statement:
      "For every provider table, `labelledSandboxes` answers exactly the VMs that carry sbx's label and aren't gone, each with its id and the label's value, another install's included, and changes nothing.",
    authority:
      "ProviderClient.ts, `labelledSandboxes`: 'Every VM at the provider with the `sbx` label: its id there (`externalId`) and the label's value (`sandboxId`) … since another install sharing the provider account may have made it.'",
    limits:
      "Tables hold at most a few dozen VMs, so a provider's later pages are reached only where its fake's page size is small (InstaBox, Sail, Boat).",
  },
  histories: lifecycleHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw(["labelled"]),
  calibrations: [
    {
      name: "labelledSandboxes misses a VM",
      law: "labelledSandboxes lists every labelled VM",
      history: calibrationHistory("a create's answer lost, then replayed"),
      corrupt: (trace) =>
        replaceObserved(trace, "step 3 answer", Outcome, (callOutcome) => {
          if (!Array.isArray(callOutcome.answer)) return callOutcome;
          return { ...callOutcome, answer: callOutcome.answer.slice(1) };
        }),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});

// ---------------------------------------------------------------------------------------------
// Errors: what one call gives when the provider refuses one of its requests.
// ---------------------------------------------------------------------------------------------

const ERROR_OPERATIONS = [
  "create",
  "state",
  "pause",
  "resume",
  "destroy",
  "destroyLeaks",
  "labelledSandboxes",
  "checkKey",
] as const;
const STATUSES = [400, 401, 500, 502, 503] as const;

const errorHistories = fc.record({
  provider: fc.constantFrom(...PROVIDER_NAMES),
  operation: fc.constantFrom(...ERROR_OPERATIONS),
  status: fc.constantFrom(...STATUSES),
  at: fc.integer({ min: 1, max: 3 }),
});
type ErrorHistory = typeof errorHistories extends fc.Arbitrary<infer Generated> ? Generated : never;

/** What a caller is owed for each answer: the failure, whether to try again, the key marked. */
const OWED_FAILURES = {
  400: { failure: "rejected", retryable: false, marked: false, triedAgain: false },
  401: { failure: "unauthorized", retryable: false, marked: true, triedAgain: false },
  500: { failure: "unavailable", retryable: true, marked: false, triedAgain: true },
  502: { failure: "unavailable", retryable: true, marked: false, triedAgain: true },
  503: { failure: "unavailable", retryable: true, marked: false, triedAgain: true },
} as const;

const errorCall = (
  providerClient: ProviderClient,
  errorHistory: ErrorHistory,
  externalId: string,
) => {
  switch (errorHistory.operation) {
    case "create":
      return providerClient
        .create({
          sandboxId: SANDBOX_IDS[1],
          operationId: operationIdOf(1),
          image: PROVIDERS[errorHistory.provider].image,
          size: "small",
        })
        .pipe(Effect.asVoid);
    case "state":
      return providerClient.state(externalId).pipe(Effect.asVoid);
    case "pause":
      return providerClient.pause(externalId);
    case "resume":
      return providerClient
        .resume({ externalId, operationId: operationIdOf(1) })
        .pipe(Effect.asVoid);
    case "destroy":
      return providerClient.destroy(externalId);
    case "destroyLeaks":
      return providerClient.destroyLeaks({ sandboxId: SANDBOX_IDS[0] });
    case "labelledSandboxes":
      return providerClient.labelledSandboxes.pipe(Effect.asVoid);
    case "checkKey":
      return providerClient.checkKey;
  }
};

const errorDriver = async (
  errorHistory: ErrorHistory,
  observe: (checkpoint: string, value: object | number) => void,
) => {
  defaultBudget.reset();
  const spec = PROVIDERS[errorHistory.provider];
  const fake = spec.makeFake({ step: 0 });
  let native = spec.running;
  if (errorHistory.operation === "resume") native = spec.paused;
  const externalId = fake.seed({ label: SANDBOX_IDS[0], native, origin: -1 });
  const transport: Transport = {
    cut: { kind: "answers", at: errorHistory.at, status: errorHistory.status },
    requests: 0,
    budget: 200,
  };
  let marks = 0;
  const callOutcome = await runOnTestClock(
    Effect.gen(function* () {
      const circuitBreaker = yield* CircuitBreaker.make({
        tripPolicy: CircuitBreaker.consecutive(1_000),
        openDuration: Duration.seconds(1),
      });
      const client = makeProviderClient(spec.providerId, {
        apiKey: Redacted.make(spec.apiKey),
        apiUrl: null,
        settings: spec.settings,
        httpClient: fakeHttpClient(fake, transport),
        callGuards: {
          circuitBreaker,
          circuitKey: errorHistory.provider,
          whenUnauthorized: Effect.sync(() => {
            marks += 1;
          }),
        },
      });
      return outcomeOf(
        yield* awaitCall(
          errorCall(client, errorHistory, externalId).pipe(Effect.as(null)),
          transport,
        ),
      );
    }),
  );
  observe("outcome", callOutcome);
  observe("requests", transport.requests);
  observe("marked", { marked: marks > 0 });
};

const errorModel = (errorHistory: ErrorHistory) => OWED_FAILURES[errorHistory.status];

const errorCheck = (
  errorHistory: ErrorHistory,
  observations: ReadonlyArray<Observation>,
  owed: ReturnType<typeof errorModel>,
): Verdict => {
  const callOutcome = observed(observations, "outcome", Outcome);
  const requests = observed(observations, "requests", Schema.Finite);
  const marked = observed(observations, "marked", Schema.Struct({ marked: Schema.Boolean }));
  if (Option.isNone(callOutcome) || Option.isNone(requests) || Option.isNone(marked)) return pass;
  const law = "a refused request fails the call as documented";
  if (requests.value < errorHistory.at) {
    return (
      differs(
        "outcome",
        law,
        callOutcome.value.ok,
        true,
        "a call whose requests were all answered failed",
      ) ??
      differs("marked", law, marked.value.marked, false) ??
      pass
    );
  }
  // A client may send a request the provider refused before acting again itself, as distilled's
  // SDKs do: the call then succeeds.
  if (owed.triedAgain && callOutcome.value.ok) {
    return differs("marked", law, marked.value.marked, owed.marked) ?? pass;
  }
  return (
    differs(
      "outcome",
      law,
      { failure: callOutcome.value.failure, retryable: callOutcome.value.retryable },
      { failure: owed.failure, retryable: owed.retryable },
    ) ??
    differs(
      "marked",
      law,
      marked.value.marked,
      owed.marked,
      "the key was marked rejected or not",
    ) ??
    pass
  );
};

oracleProperty({
  id: "a refused request fails the call as documented",
  law: {
    statement:
      "For every call of the contract and every request of it the provider answers with 401, 5xx or 400 instead of acting, the call fails with `unauthorized` and not retryable, marking the key rejected; with `unavailable` and retryable, or succeeds when the client sent the request again itself; or with `rejected` and not retryable; and only a 401 marks the key. A call that never sent that request succeeds.",
    authority:
      "ProviderError.ts: '`retryable` says whether trying again can help'. AGENTS.md, Workflows: 'A provider failure marked `retryable` is tried again; any other failure is recorded as `failed`' and '`unauthorized` doesn't count, and marks that connection's key rejected'. RFC 9110: a 401 refuses the request's credentials, a 5xx is the server's failure, a 400 the request's.",
    limits:
      "A 403, 404, 409 and 429 mean different things at each provider (a key, a call, a busy VM, a quota), so they are judged only where the lifecycle laws reach them. The provider's error body is its documented envelope with a message and no code.",
  },
  histories: {
    arbitrary: errorHistories,
    runs: 60,
    fixedSeeds: [1],
    bases: 1,
    states: ["a 401 refuses the key"],
    measured: ["the refused request was sent"],
    constructed: PROVIDER_NAMES.map((provider) => ({
      name: `${provider}: a create's key refused`,
      enters: ["a 401 refuses the key"],
      build: (baseErrorHistory: ErrorHistory): ErrorHistory => ({
        ...baseErrorHistory,
        provider,
        operation: "create",
        status: 401,
        at: 1,
      }),
    })),
  },
  model: errorModel,
  reached: (errorHistory, trace) => {
    const states = new Set<string>();
    const requests = Option.getOrElse(observed(trace, "requests", Schema.Finite), () => 0);
    if (requests >= errorHistory.at) states.add("the refused request was sent");
    if (requests >= errorHistory.at && errorHistory.status === 401)
      states.add("a 401 refuses the key");
    return states;
  },
  driver: errorDriver,
  check: errorCheck,
  calibrations: [
    {
      name: "a refused key leaves the key unmarked",
      law: "a refused request fails the call as documented",
      history: { constructed: "superserve: a create's key refused" },
      corrupt: (trace) =>
        replaceObserved(trace, "marked", Schema.Struct({ marked: Schema.Boolean }), () => ({
          marked: false,
        })),
    },
  ],
  owns: [
    "apps/server/src/connection/provider/superserve/SuperserveClient.ts",
    "apps/server/src/connection/provider/instabox/InstaboxClient.ts",
    "apps/server/src/connection/provider/sailboxes/SailboxesClient.ts",
    "apps/server/src/connection/provider/beam/BeamClient.ts",
    "apps/server/src/connection/provider/sprites/SpritesClient.ts",
    "apps/server/src/connection/provider/vercel/VercelClient.ts",
    "apps/server/src/connection/provider/e2b/E2bClient.ts",
    "apps/server/src/connection/provider/boat/BoatClient.ts",
    "apps/server/src/connection/provider/daytona/DaytonaClient.ts",
  ],
});
