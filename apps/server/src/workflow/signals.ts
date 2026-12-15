import type { OperationId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Crypto from "node:crypto";

import { ProviderSandboxObservation } from "../connection/provider/ProviderClient.ts";
import { runsJobInstance } from "../outbox/OutboxJob.ts";
import { workflowCall, WorkflowStep } from "./steps.ts";

/** What an operation waits for: its own VM reaching a state. */
export interface ProviderWait {
  readonly operationId: OperationId;
  readonly waitTarget: string;
  readonly externalId: string;
}

/**
 * The event type a wait listens for. It names the operation, the state and the VM, so an event
 * meant for another operation, an older VM or another transition never ends the wait.
 */
export const providerSignalType = (providerWait: ProviderWait) =>
  Crypto.createHash("sha256")
    .update(
      JSON.stringify([providerWait.operationId, providerWait.waitTarget, providerWait.externalId]),
    )
    .digest("hex");

const ProviderSignal = Schema.fromJsonString(ProviderSandboxObservation);
const encodeProviderSignal = Schema.encodeEffect(ProviderSignal);
const decodeProviderSignal = Schema.decodeEffect(ProviderSignal);

/**
 * Sends an event to a running Workflow instance, as the runtime hands it to the server; an
 * instance that has already finished takes no notice.
 * @effect-leakable-service
 */
export class WorkflowSignal extends Context.Service<
  WorkflowSignal,
  (instanceId: string, eventType: string, payload: string) => Promise<void>
>()("@sbx/server/workflow/WorkflowSignal") {}

/** Waits for what the observer saw of the VM; none after `timeout`. */
export const waitForProvider = Effect.fnUntraced(function* (
  name: string,
  providerWait: ProviderWait,
  timeout: Duration.Duration,
) {
  const workflowStep = yield* WorkflowStep;
  if (!runsJobInstance(workflowStep.instanceId, providerWait.operationId)) {
    return yield* Effect.die(
      `The Workflow instance ${workflowStep.instanceId} waited for operation ${providerWait.operationId}.`,
    );
  }
  const payload = yield* workflowCall(name, () =>
    workflowStep.waitForEvent(name, providerSignalType(providerWait), Duration.toMinutes(timeout)),
  );
  if (payload === null) return Option.none<ProviderSandboxObservation>();
  return Option.some(yield* decodeProviderSignal(payload).pipe(Effect.orDie));
});

/** Ends the wait of the operation the Workflow instance `instanceId` runs. */
export const signalProvider = Effect.fnUntraced(function* (
  instanceId: string,
  providerWait: ProviderWait,
  providerSandboxObservation: ProviderSandboxObservation,
) {
  const workflowSignal = yield* WorkflowSignal;
  const payload = yield* encodeProviderSignal(providerSandboxObservation).pipe(Effect.orDie);
  yield* workflowCall("SignalProvider", () =>
    workflowSignal(instanceId, providerSignalType(providerWait), payload),
  );
});
