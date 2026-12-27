import { OperationId, SandboxId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";
import { RecordedPlan } from "../service/ServiceResourceStore.ts";

/**
 * A sandbox's operations and the cleanup after them, one at a time; its observations have a queue
 * of their own, so one can end the wait of the operation in front.
 */
export const sandboxQueueOf = (sandboxId: SandboxId) => `sandbox:${sandboxId}`;

export const sandboxObservationQueueOf = (sandboxId: SandboxId) =>
  `sandbox-observation:${sandboxId}`;

/** Its app's setup, beside the operations: a pause or a delete never waits for it. */
export const sandboxApplicationQueueOf = (sandboxId: SandboxId) =>
  `sandbox-application:${sandboxId}`;

export const SandboxRun = Schema.Struct({
  sandboxId: SandboxId,
  operationId: OperationId,
});

export const SandboxObserve = Schema.Struct({
  sandboxId: SandboxId,
  externalId: Schema.String,
  providerEventId: Schema.NullOr(Schema.String),
});

export const SandboxDestroyLeaks = Schema.Struct({ sandboxId: SandboxId });

/**
 * How the workspace was left for the app: prepared (a create or a restart), with the resources
 * the operation started; or resumed, with whether the VM booted again and the checkout moved.
 */
export const ApplicationStart = Schema.TaggedUnion({
  Prepared: { recordedPlan: RecordedPlan },
  Resumed: { booted: Schema.Boolean, movedHead: Schema.Boolean },
});
export type ApplicationStart = typeof ApplicationStart.Type;

/** The app of a sandbox whose workspace `operationId` got ready at `revision`. */
export const SandboxApplication = Schema.Struct({
  sandboxId: SandboxId,
  operationId: OperationId,
  revision: Schema.Int,
  applicationStart: ApplicationStart,
});

/** Runs a sandbox operation; its Workflow instance is named after the operation. */
export const SandboxRunJob = OutboxJob("SandboxRun", SandboxRun, {
  instanceIdOf: ({ operationId }) => operationId,
});

export const SandboxObserveJob = OutboxJob("SandboxObserve", SandboxObserve);

export const SandboxDestroyLeaksJob = OutboxJob("SandboxDestroyLeaks", SandboxDestroyLeaks);

export const SandboxApplicationJob = OutboxJob("SandboxApplication", SandboxApplication);
