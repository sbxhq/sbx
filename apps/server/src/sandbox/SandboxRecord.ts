import {
  ApplicationState,
  isExplainedApplicationState,
  OperationId,
  SandboxStates,
  StateDetail,
  isTransientSandboxState,
} from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { StoredSandbox } from "./schema.ts";

const Absent = Schema.Null.pipe(Schema.withConstructorDefault(Effect.succeed(null)));

export const Running = Schema.Struct({
  state: Schema.Literal(SandboxStates.Running),
  operationId: Absent,
  externalId: Schema.String,
  applicationState: ApplicationState,
  applicationDetail: Schema.NullOr(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
  stateDetail: Absent,
  revision: Schema.Int,
}).check(
  Schema.makeFilter(
    (running: {
      readonly applicationState: ApplicationState;
      readonly applicationDetail: string | null;
    }) =>
      running.applicationDetail === null || isExplainedApplicationState(running.applicationState),
    { expected: "an application detail only while the application failed or is unprepared" },
  ),
);
export type Running = typeof Running.Type;

export const Paused = Schema.Struct({
  state: Schema.Literal(SandboxStates.Paused),
  operationId: Absent,
  externalId: Schema.String,
  applicationState: Absent,
  applicationDetail: Absent,
  stateDetail: Absent,
  revision: Schema.Int,
});
export type Paused = typeof Paused.Type;

export const Failed = Schema.Struct({
  state: Schema.Literal(SandboxStates.Failed),
  operationId: Absent,
  externalId: Schema.NullOr(Schema.String),
  applicationState: Absent,
  applicationDetail: Absent,
  stateDetail: StateDetail,
  revision: Schema.Int,
});
export type Failed = typeof Failed.Type;

export const Provisioning = Schema.Struct({
  state: Schema.Literals([SandboxStates.Creating, SandboxStates.Restarting]),
  operationId: OperationId,
  externalId: Schema.NullOr(Schema.String),
  applicationState: Absent,
  applicationDetail: Absent,
  stateDetail: Absent,
  revision: Schema.Int,
});
export type Provisioning = typeof Provisioning.Type;

export const Operating = Schema.Struct({
  state: Schema.Literals([SandboxStates.Updating, SandboxStates.Pausing, SandboxStates.Resuming]),
  operationId: OperationId,
  externalId: Schema.String,
  applicationState: Absent,
  applicationDetail: Absent,
  stateDetail: Absent,
  revision: Schema.Int,
});
export type Operating = typeof Operating.Type;

export const Deleting = Schema.Struct({
  state: Schema.Literal(SandboxStates.Deleting),
  operationId: OperationId,
  externalId: Schema.NullOr(Schema.String),
  applicationState: Absent,
  applicationDetail: Absent,
  stateDetail: Schema.NullOr(StateDetail),
  revision: Schema.Int,
});
export type Deleting = typeof Deleting.Type;

/** Its fields are exactly the state columns of a `sandboxes` row, so a row decodes into one. */
export const SandboxRecord = Schema.Union([
  Running,
  Paused,
  Failed,
  Provisioning,
  Operating,
  Deleting,
]);
export type SandboxRecord = typeof SandboxRecord.Type;

export type InOperation = Provisioning | Operating | Deleting;

export const decodeRecord = Schema.decodeUnknownResult(SandboxRecord);

/** A stored sandbox always decodes; one that doesn't is a bug, so it dies. */
export const readRecord = Effect.fnUntraced(function* (storedSandbox: StoredSandbox) {
  return yield* Schema.decodeUnknownEffect(SandboxRecord)(storedSandbox);
}, Effect.orDie);

export const isInOperation = (sandboxRecord: SandboxRecord): sandboxRecord is InOperation =>
  isTransientSandboxState(sandboxRecord.state);
