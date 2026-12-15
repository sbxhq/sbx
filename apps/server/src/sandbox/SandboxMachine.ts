import {
  OperationFailed,
  OperationId,
  ProviderMissing,
  SandboxAction,
  SandboxEventType,
  SandboxEvents,
  SandboxStates,
  type ApplicationState,
  SandboxState,
  type SandboxStatus,
  SandboxStatuses,
} from "@sbx/contract";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  type ProviderSandboxObservation,
  ProviderSandboxObservations,
} from "../connection/provider/ProviderClient.ts";

import {
  Deleting,
  Failed,
  isInOperation,
  Operating,
  Paused,
  Provisioning,
  Running,
  SandboxRecord,
} from "./SandboxRecord.ts";

export const SandboxCommand = Schema.Union([
  SandboxAction,
  Schema.Literal(SandboxEvents.UpdateEnvironment),
]);
export type SandboxCommand = typeof SandboxCommand.Type;

export type SandboxEvent =
  | {
      readonly _tag: SandboxCommand;
      readonly operationId: OperationId;
    }
  | {
      readonly _tag: typeof SandboxEvents.Provisioned;
      readonly operationId: OperationId;
      readonly externalId: string;
    }
  | { readonly _tag: typeof SandboxEvents.Succeeded; readonly operationId: OperationId }
  | {
      readonly _tag: typeof SandboxEvents.Failed;
      readonly operationId: OperationId;
      readonly message: string;
      /** The VM was destroyed or handed to a dead letter, so the sandbox stops pointing at it. */
      readonly releasesProviderSandbox: boolean;
    }
  | { readonly _tag: typeof SandboxEvents.ProviderMissing }
  | {
      readonly _tag: typeof SandboxEvents.ApplicationChanged;
      readonly applicationState: ApplicationState;
      /** Why, for the history: what a failed health check printed. */
      readonly message?: string;
    }
  | {
      readonly _tag: typeof Observed;
      readonly externalId: string;
      readonly observation: ProviderSandboxObservation;
      /** The operation a pause or resume by the provider runs as. */
      readonly operationId: OperationId;
    };

export type EventType = SandboxEvent["_tag"];

/**
 * What the provider says about a VM. The machine turns it into the event it leads to (a pause,
 * resume or missing VM), which is what the history records, or into nothing.
 */
export const Observed = "observed";

/** Every event but an observation: what the history records. */
export type RecordedEvent = Exclude<SandboxEvent, { readonly _tag: typeof Observed }>;

export const Removed = "removed";
export const AlreadyDone = "already_done";

export type Target = SandboxState | typeof Removed | typeof AlreadyDone;

type Graph = { readonly [From in SandboxState]: { readonly [On in EventType]?: Target } };

export const SandboxMachine: Graph = {
  [SandboxStates.Creating]: {
    [SandboxEvents.Provisioned]: SandboxStates.Creating,
    [SandboxEvents.Succeeded]: SandboxStates.Running,
    [SandboxEvents.Failed]: SandboxStates.Failed,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
  },
  [SandboxStates.Running]: {
    [SandboxEvents.Pause]: SandboxStates.Pausing,
    [SandboxEvents.Restart]: SandboxStates.Restarting,
    [SandboxEvents.UpdateEnvironment]: SandboxStates.Updating,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
    [SandboxEvents.Resume]: AlreadyDone,
    [SandboxEvents.ProviderMissing]: SandboxStates.Failed,
    [SandboxEvents.ApplicationChanged]: SandboxStates.Running,
  },
  [SandboxStates.Paused]: {
    [SandboxEvents.Resume]: SandboxStates.Resuming,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
    [SandboxEvents.Pause]: AlreadyDone,
    [SandboxEvents.ProviderMissing]: SandboxStates.Failed,
  },
  [SandboxStates.Failed]: {
    [SandboxEvents.Restart]: SandboxStates.Restarting,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
  },
  [SandboxStates.Restarting]: {
    [SandboxEvents.Provisioned]: SandboxStates.Restarting,
    [SandboxEvents.Succeeded]: SandboxStates.Running,
    [SandboxEvents.Failed]: SandboxStates.Failed,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
    [SandboxEvents.Restart]: AlreadyDone,
  },
  [SandboxStates.Updating]: {
    [SandboxEvents.Succeeded]: SandboxStates.Running,
    [SandboxEvents.Failed]: SandboxStates.Failed,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
  },
  [SandboxStates.Pausing]: {
    [SandboxEvents.Succeeded]: SandboxStates.Paused,
    [SandboxEvents.Failed]: SandboxStates.Failed,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
    [SandboxEvents.Pause]: AlreadyDone,
  },
  [SandboxStates.Resuming]: {
    // A provider that resumes into a new provider sandbox records its id before it is running.
    [SandboxEvents.Provisioned]: SandboxStates.Resuming,
    [SandboxEvents.Succeeded]: SandboxStates.Running,
    [SandboxEvents.Failed]: SandboxStates.Failed,
    [SandboxEvents.Delete]: SandboxStates.Deleting,
    [SandboxEvents.Resume]: AlreadyDone,
  },
  [SandboxStates.Deleting]: {
    [SandboxEvents.Succeeded]: Removed,
    [SandboxEvents.Failed]: SandboxStates.Deleting,
    [SandboxEvents.Delete]: AlreadyDone,
  },
};

export type Transition = Data.TaggedEnum<{
  /** `recordedEvent` is what the history records: for an observation, the event it led to. */
  Changed: { readonly sandbox: SandboxRecord; readonly recordedEvent: RecordedEvent };
  Removed: { readonly recordedEvent: RecordedEvent };
  Unchanged: {};
}>;
export const Transition = Data.taggedEnum<Transition>();

export class CommandNotAllowed extends Schema.TaggedError<CommandNotAllowed>()(
  "CommandNotAllowed",
  { command: SandboxCommand, state: SandboxState },
) {}

export class StaleOperation extends Schema.TaggedError<StaleOperation>()("StaleOperation", {
  operationId: OperationId,
  state: SandboxState,
}) {}

export class OutcomeNotPossible extends Schema.TaggedError<OutcomeNotPossible>()(
  "OutcomeNotPossible",
  { event: SandboxEventType, state: SandboxState },
) {}

export type Rejection = CommandNotAllowed | StaleOperation | OutcomeNotPossible;

const OperatingState = Schema.Literals([
  SandboxStates.Updating,
  SandboxStates.Pausing,
  SandboxStates.Resuming,
]);

const isOperatingState = (sandboxState: SandboxState): sandboxState is Operating["state"] =>
  Schema.is(OperatingState)(sandboxState);

/** What an operation reports about itself: `provisioned`, `succeeded` or `failed`. */
export type Outcome = Extract<
  SandboxEvent,
  { readonly _tag: "provisioned" | "succeeded" | "failed" }
>;

const isOutcome = (sandboxEvent: SandboxEvent): sandboxEvent is Outcome =>
  sandboxEvent._tag === SandboxEvents.Provisioned ||
  sandboxEvent._tag === SandboxEvents.Succeeded ||
  sandboxEvent._tag === SandboxEvents.Failed;

/** A failed application keeps why; any other state has nothing to explain. */
const applicationDetailOf = (applicationChanged: {
  readonly applicationState: ApplicationState;
  readonly message?: string;
}) => {
  if (applicationChanged.applicationState !== "failed") return null;
  return applicationChanged.message ?? null;
};

const isObservation = (sandboxEvent: SandboxEvent) =>
  sandboxEvent._tag === SandboxEvents.ProviderMissing ||
  sandboxEvent._tag === SandboxEvents.ApplicationChanged;

const unchanged: Result.Result<Transition, Rejection> = Result.succeed(Transition.Unchanged());

const changed = (
  recordedEvent: RecordedEvent,
  sandboxRecord: SandboxRecord,
): Result.Result<Transition, Rejection> =>
  Result.succeed(Transition.Changed({ sandbox: sandboxRecord, recordedEvent }));

const notInGraph = (sandboxRecord: SandboxRecord, recordedEvent: RecordedEvent) => {
  if (isObservation(recordedEvent)) return unchanged;
  if (isOutcome(recordedEvent)) {
    return Result.fail(
      new OutcomeNotPossible({ event: recordedEvent._tag, state: sandboxRecord.state }),
    );
  }
  return Result.fail(
    new CommandNotAllowed({ command: recordedEvent._tag, state: sandboxRecord.state }),
  );
};

const take = (
  sandboxRecord: SandboxRecord,
  recordedEvent: RecordedEvent,
  target: Target,
): Result.Result<Transition, Rejection> => {
  if (target === AlreadyDone) return unchanged;
  if (target === Removed) return Result.succeed(Transition.Removed({ recordedEvent }));
  const revision = sandboxRecord.revision + 1;
  const { externalId } = sandboxRecord;
  switch (recordedEvent._tag) {
    case SandboxEvents.Provisioned:
      if (!isInOperation(sandboxRecord) || externalId === recordedEvent.externalId)
        return unchanged;
      return changed(
        recordedEvent,
        SandboxRecord.make({
          ...sandboxRecord,
          externalId: recordedEvent.externalId,
          revision,
        }),
      );
    case SandboxEvents.Failed: {
      if (!isInOperation(sandboxRecord)) return unchanged;
      const stateDetail = OperationFailed.make({
        operation: sandboxRecord.state,
        message: recordedEvent.message,
      });
      if (sandboxRecord.state === SandboxStates.Deleting)
        return changed(recordedEvent, Deleting.make({ ...sandboxRecord, stateDetail, revision }));
      let failedExternalId = externalId;
      if (recordedEvent.releasesProviderSandbox) failedExternalId = null;
      return changed(
        recordedEvent,
        Failed.make({
          state: SandboxStates.Failed,
          externalId: failedExternalId,
          stateDetail,
          revision,
        }),
      );
    }
    case SandboxEvents.Succeeded:
      if (externalId === null) {
        return Result.fail(
          new OutcomeNotPossible({ event: recordedEvent._tag, state: sandboxRecord.state }),
        );
      }
      if (target === SandboxStates.Paused) {
        return changed(
          recordedEvent,
          Paused.make({ state: SandboxStates.Paused, externalId, revision }),
        );
      }
      return changed(
        recordedEvent,
        Running.make({
          state: SandboxStates.Running,
          externalId,
          applicationState: "starting",
          revision,
        }),
      );
    case SandboxEvents.ProviderMissing:
      return changed(
        recordedEvent,
        Failed.make({
          state: SandboxStates.Failed,
          externalId: null,
          stateDetail: ProviderMissing.make({}),
          revision,
        }),
      );
    case SandboxEvents.ApplicationChanged: {
      if (sandboxRecord.state !== SandboxStates.Running) return unchanged;
      const applicationDetail = applicationDetailOf(recordedEvent);
      if (
        sandboxRecord.applicationState === recordedEvent.applicationState &&
        sandboxRecord.applicationDetail === applicationDetail
      ) {
        return unchanged;
      }
      return changed(
        recordedEvent,
        Running.make({
          ...sandboxRecord,
          applicationState: recordedEvent.applicationState,
          applicationDetail,
          revision,
        }),
      );
    }
    case SandboxEvents.Pause:
    case SandboxEvents.Resume:
    case SandboxEvents.Restart:
    case SandboxEvents.Delete:
    case SandboxEvents.UpdateEnvironment:
      return startOperation(sandboxRecord, recordedEvent, target);
  }
};

const startOperation = (
  sandboxRecord: SandboxRecord,
  command: Extract<SandboxEvent, { readonly _tag: SandboxCommand }>,
  sandboxState: SandboxState,
): Result.Result<Transition, Rejection> => {
  const { operationId } = command;
  const { externalId } = sandboxRecord;
  const revision = sandboxRecord.revision + 1;
  const notAllowed = Result.fail(
    new CommandNotAllowed({ command: command._tag, state: sandboxRecord.state }),
  );
  if (sandboxState === SandboxStates.Deleting) {
    return changed(
      command,
      Deleting.make({
        state: sandboxState,
        operationId,
        externalId,
        stateDetail: null,
        revision,
      }),
    );
  }
  if (isOperatingState(sandboxState)) {
    if (externalId === null) return notAllowed;
    return changed(
      command,
      Operating.make({ state: sandboxState, operationId, externalId, revision }),
    );
  }
  if (sandboxState === SandboxStates.Creating || sandboxState === SandboxStates.Restarting) {
    return changed(
      command,
      Provisioning.make({ state: sandboxState, operationId, externalId, revision }),
    );
  }
  return notAllowed;
};

/** The event each view of the VM leads to; a `failed` VM leads to none: a restart replaces it. */
const EVENT_OF_OBSERVATION: {
  readonly [Observation in ProviderSandboxObservation]:
    | typeof SandboxEvents.Pause
    | typeof SandboxEvents.Resume
    | typeof SandboxEvents.ProviderMissing
    | null;
} = {
  [ProviderSandboxObservations.Running]: SandboxEvents.Resume,
  [ProviderSandboxObservations.Starting]: SandboxEvents.Resume,
  [ProviderSandboxObservations.Paused]: SandboxEvents.Pause,
  [ProviderSandboxObservations.Pausing]: SandboxEvents.Pause,
  [ProviderSandboxObservations.Gone]: SandboxEvents.ProviderMissing,
  [ProviderSandboxObservations.Failed]: null,
};

/**
 * Only a running or paused sandbox follows its VM: an operation owns a transient one and reads the
 * VM itself, and a failed one waits for a restart. A VM the sandbox doesn't point at (a leak, or
 * one a restart replaced) leads to nothing.
 */
const eventOfObservation = (
  sandboxRecord: SandboxRecord,
  observed: Extract<SandboxEvent, { readonly _tag: typeof Observed }>,
): Option.Option<RecordedEvent> => {
  if (sandboxRecord.externalId !== observed.externalId) return Option.none();
  if (
    sandboxRecord.state !== SandboxStates.Running &&
    sandboxRecord.state !== SandboxStates.Paused
  ) {
    return Option.none();
  }
  const eventType = EVENT_OF_OBSERVATION[observed.observation];
  if (eventType === null) return Option.none();
  if (eventType === SandboxEvents.ProviderMissing) return Option.some({ _tag: eventType });
  return Option.some({ _tag: eventType, operationId: observed.operationId });
};

const isStaleOutcome = (
  sandboxRecord: SandboxRecord,
  sandboxEvent: SandboxEvent,
): sandboxEvent is Outcome =>
  isOutcome(sandboxEvent) &&
  !(isInOperation(sandboxRecord) && sandboxRecord.operationId === sandboxEvent.operationId);

/**
 * A `Changed` record has `revision` one higher; the caller writes it only if the row still
 * has the revision it read.
 */
export const transition = (
  sandboxRecord: SandboxRecord,
  sandboxEvent: SandboxEvent,
): Result.Result<Transition, Rejection> => {
  if (sandboxEvent._tag === Observed) {
    return Option.match(eventOfObservation(sandboxRecord, sandboxEvent), {
      onNone: () => unchanged,
      onSome: (observedEvent) => transition(sandboxRecord, observedEvent),
    });
  }
  if (isStaleOutcome(sandboxRecord, sandboxEvent)) {
    return Result.fail(
      new StaleOperation({ operationId: sandboxEvent.operationId, state: sandboxRecord.state }),
    );
  }
  const target = SandboxMachine[sandboxRecord.state][sandboxEvent._tag];
  if (target === undefined) return notInGraph(sandboxRecord, sandboxEvent);
  return take(sandboxRecord, sandboxEvent, target);
};

export const initialRecord = (operationId: OperationId): Provisioning =>
  Provisioning.make({
    state: SandboxStates.Creating,
    operationId,
    externalId: null,
    revision: 1,
  });

export const actions = (
  sandboxRecord: Pick<SandboxRecord, "state">,
): ReadonlyArray<SandboxAction> =>
  SandboxAction.literals.filter((action) => {
    const target = SandboxMachine[sandboxRecord.state][action];
    return target !== undefined && target !== AlreadyDone;
  });

export type SandboxGoal = "running" | "stopped" | "deleted";

/** A new request may retry a failure. Polling that request must surface its failure instead. */
export const nextStep = (
  sandboxState: SandboxState,
  sandboxGoal: SandboxGoal,
  retryFailed: boolean,
): SandboxAction | "ready" | "wait" | "failed" => {
  const available = actions({ state: sandboxState });
  switch (sandboxGoal) {
    case "running":
      if (sandboxState === SandboxStates.Running) return "ready";
      if (sandboxState === SandboxStates.Failed && !retryFailed) return "failed";
      if (available.includes(SandboxEvents.Resume)) return SandboxEvents.Resume;
      if (available.includes(SandboxEvents.Restart)) return SandboxEvents.Restart;
      return "wait";
    case "stopped":
      if (
        sandboxState === SandboxStates.Paused ||
        sandboxState === SandboxStates.Failed ||
        sandboxState === SandboxStates.Deleting
      )
        return "ready";
      if (available.includes(SandboxEvents.Pause)) return SandboxEvents.Pause;
      return "wait";
    case "deleted":
      // Deletion completes when the row disappears.
      if (available.includes(SandboxEvents.Delete)) return SandboxEvents.Delete;
      return "wait";
  }
};

const APPLICATION_STATUS: { readonly [Application in ApplicationState]: SandboxStatus } = {
  starting: SandboxStatuses.Starting,
  healthy: SandboxStatuses.Ready,
  unverified: SandboxStatuses.Unverified,
  stopped: SandboxStatuses.ApplicationStopped,
  failed: SandboxStatuses.ApplicationFailed,
};

export const status = (sandboxRecord: SandboxRecord): SandboxStatus => {
  if (sandboxRecord.state === SandboxStates.Running)
    return APPLICATION_STATUS[sandboxRecord.applicationState];
  return sandboxRecord.state;
};
