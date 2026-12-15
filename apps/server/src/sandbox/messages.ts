import { OperationId, SandboxId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/**
 * A sandbox's operations and the cleanup after them, one at a time; its observations have a queue
 * of their own, so one can end the wait of the operation in front.
 */
export const sandboxQueueOf = (sandboxId: SandboxId) => `sandbox:${sandboxId}`;

export const sandboxObservationQueueOf = (sandboxId: SandboxId) =>
  `sandbox-observation:${sandboxId}`;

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

/** Runs a sandbox operation; its Workflow instance is named after the operation. */
export const SandboxRunJob = OutboxJob("SandboxRun", SandboxRun, {
  instanceIdOf: ({ operationId }) => operationId,
});

export const SandboxObserveJob = OutboxJob("SandboxObserve", SandboxObserve);

export const SandboxDestroyLeaksJob = OutboxJob("SandboxDestroyLeaks", SandboxDestroyLeaks);
