import {
  ApplicationState,
  isExplainedApplicationState,
  OperationId,
  newId,
  type SandboxState,
  SandboxEvents,
} from "@sbx/contract";
import { ProviderSandboxObservation } from "@sbx/server/connection/provider/ProviderClient";
import {
  Observed,
  transition,
  type Rejection,
  type SandboxCommand,
  SandboxEvent,
  Transition,
} from "@sbx/server/sandbox/SandboxMachine";
import { isInOperation, type SandboxRecord } from "@sbx/server/sandbox/SandboxRecord";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const PROVIDER_ID_REQUIRED: ReadonlySet<SandboxState> = new Set([
  "running",
  "paused",
  "pausing",
  "resuming",
  "updating",
]);

const DETAIL_ALLOWED: ReadonlySet<SandboxState> = new Set(["failed", "deleting"]);

export const violations = (sandboxRecord: SandboxRecord): Array<string> => {
  const columns = sandboxRecord;
  const broken: Array<string> = [];
  if ((columns.operationId !== null) !== isInOperation(sandboxRecord)) {
    broken.push("operation_id is set exactly in transient states");
  }
  if ((columns.applicationState !== null) !== (columns.state === "running")) {
    broken.push("application_state is set exactly in running");
  }
  if (
    columns.applicationDetail !== null &&
    (columns.applicationState === null || !isExplainedApplicationState(columns.applicationState))
  ) {
    broken.push("application_detail is only set while the application failed or is unprepared");
  }
  if (PROVIDER_ID_REQUIRED.has(columns.state) && columns.externalId === null) {
    broken.push(`external_id is set in ${columns.state}`);
  }
  if (columns.stateDetail !== null && !DETAIL_ALLOWED.has(columns.state)) {
    broken.push("state_detail is only set in failed or deleting");
  }
  if (columns.state === "failed" && columns.stateDetail === null) {
    broken.push("a failed sandbox says why");
  }
  return broken;
};

export const keyOf = (sandboxRecord: SandboxRecord): string =>
  JSON.stringify([
    sandboxRecord.state,
    sandboxRecord.operationId,
    sandboxRecord.externalId,
    sandboxRecord.applicationState,
    sandboxRecord.applicationDetail,
    sandboxRecord.stateDetail,
  ]);

export const operationIds = [
  Schema.decodeSync(OperationId)(newId("operation")),
  Schema.decodeSync(OperationId)(newId("operation")),
] as const;

const eventsFor = (sandboxRecord: SandboxRecord): Array<SandboxEvent> => {
  const [first, second] = operationIds;
  let newOperationId = first;
  if (isInOperation(sandboxRecord) && sandboxRecord.operationId === first) newOperationId = second;
  let newProviderSandboxId = "vm-a";
  if (sandboxRecord.externalId === "vm-a") newProviderSandboxId = "vm-b";
  const commands: ReadonlyArray<SandboxCommand> = [
    SandboxEvents.Pause,
    SandboxEvents.Resume,
    SandboxEvents.Restart,
    SandboxEvents.Delete,
    SandboxEvents.UpdateEnvironment,
  ];
  return [
    ...commands.map((command) => SandboxEvent[command]({ operationId: newOperationId })),
    ...operationIds.flatMap((operationId): Array<SandboxEvent> => [
      SandboxEvent[SandboxEvents.Provisioned]({ operationId, externalId: newProviderSandboxId }),
      SandboxEvent[SandboxEvents.Succeeded]({ operationId }),
      SandboxEvent[SandboxEvents.Failed]({
        operationId,
        message: "the provider said no",
        releasesProviderSandbox: false,
      }),
      SandboxEvent[SandboxEvents.Failed]({
        operationId,
        message: "the provider sandbox never got running",
        releasesProviderSandbox: true,
      }),
    ]),
    SandboxEvent[SandboxEvents.ProviderMissing](),
    ...ApplicationState.literals.map((applicationState) =>
      SandboxEvent[SandboxEvents.ApplicationChanged]({ applicationState }),
    ),
    // A failure with a reason, and another with a different one, which must replace it.
    ...["setup exited with 1", "web ended with exit code 3"].map((message) =>
      SandboxEvent[SandboxEvents.ApplicationChanged]({ applicationState: "failed", message }),
    ),
    SandboxEvent[SandboxEvents.ApplicationChanged]({
      applicationState: "unprepared",
      message: "the checkout failed",
    }),
    // What the provider says about the sandbox's own VM, and about another one.
    ...[sandboxRecord.externalId ?? "vm-a", "vm-other"].flatMap((externalId) =>
      ProviderSandboxObservation.literals.map((observation) =>
        SandboxEvent[Observed]({ externalId, observation, operationId: newOperationId }),
      ),
    ),
  ];
};

export type Step = {
  readonly from: SandboxRecord;
  readonly event: SandboxEvent;
  readonly outcome: Result.Result<Transition, Rejection>;
};

export const accepted = (
  transitionResult: Result.Result<Transition, Rejection>,
): Transition | undefined => {
  if (Result.isFailure(transitionResult)) return undefined;
  return transitionResult.success;
};

export const changedTo = (
  transitionResult: Result.Result<Transition, Rejection>,
): SandboxRecord | undefined => {
  const made = accepted(transitionResult);
  if (!Transition.$is("Changed")(made)) return undefined;
  return made.sandbox;
};

export const rejected = (
  transitionResult: Result.Result<Transition, Rejection>,
): Rejection | undefined => {
  if (Result.isSuccess(transitionResult)) return undefined;
  return transitionResult.failure;
};

export type Walk = {
  readonly records: ReadonlyMap<string, SandboxRecord>;
  readonly steps: ReadonlyArray<Step>;
};

export const walk = (sandboxRecord: SandboxRecord): Walk => {
  const records = new Map([[keyOf(sandboxRecord), sandboxRecord]]);
  const steps: Array<Step> = [];
  const queue = [sandboxRecord];
  for (let sandbox = queue.shift(); sandbox !== undefined; sandbox = queue.shift()) {
    for (const event of eventsFor(sandbox)) {
      const transitionResult = transition(sandbox, event);
      steps.push({ from: sandbox, event, outcome: transitionResult });
      const next = changedTo(transitionResult);
      if (next === undefined) continue;
      const key = keyOf(next);
      if (records.has(key)) continue;
      records.set(key, next);
      queue.push(next);
    }
  }
  return { records, steps };
};

export const canReach = (
  { steps }: Walk,
  goal: (sandbox: SandboxRecord, step: Step | undefined) => boolean,
): Set<string> => {
  const predecessors = new Map<string, Set<string>>();
  const reached = new Set<string>();
  for (const step of steps) {
    const from = keyOf(step.from);
    if (goal(step.from, undefined) || goal(step.from, step)) reached.add(from);
    const next = changedTo(step.outcome);
    if (next === undefined) continue;
    const to = keyOf(next);
    const known = predecessors.get(to) ?? new Set<string>();
    known.add(from);
    predecessors.set(to, known);
  }
  const queue = [...reached];
  for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
    for (const predecessor of predecessors.get(key) ?? []) {
      if (reached.has(predecessor)) continue;
      reached.add(predecessor);
      queue.push(predecessor);
    }
  }
  return reached;
};
