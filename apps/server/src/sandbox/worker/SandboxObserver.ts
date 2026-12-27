import { newOperationId, SandboxEvents, type SandboxId } from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { Connection } from "../../connection/Connection.ts";
import {
  type ProviderSandboxObservation,
  ProviderSandboxObservations,
} from "../../connection/provider/ProviderClient.ts";
import { Database } from "../../database/Database.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { Observed, SandboxEvent, SandboxMachine } from "../SandboxMachine.ts";
import { signalProvider } from "../../workflow/signals.ts";
import { sandboxQueueOf } from "../messages.ts";
import { WaitTarget } from "../operationFields.ts";
import { isInOperation, readRecord } from "../SandboxRecord.ts";
import { Actor, SandboxStore } from "../SandboxStore.ts";
import * as tables from "../schema.ts";

/** A state read for an observation: a few quick retries; a later event or the reconcile looks again. */
const OBSERVATION_RETRY = Schedule.spaced("1 second").pipe(Schedule.upTo({ times: 3 }));

const isWaitTarget = Schema.is(WaitTarget);

export class SandboxObserver extends Context.Service<SandboxObserver>()(
  "@sbx/server/sandbox/worker/SandboxObserver",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const connection = yield* Connection;
      const sandboxStore = yield* SandboxStore;
      const outbox = yield* Outbox;

      /**
       * An event is a reason to look, never the truth: the VM is read again and written at the
       * revision this looked at, so a late or out-of-order event can't record the wrong state.
       * A sandbox in an operation isn't written: the observation wakes the operation when it is
       * what the operation waits for (or `failed`, or `gone`, which end the wait too).
       */
      const observeProviderSandbox = Effect.fn("SandboxObserver.observeProviderSandbox")(
        function* (input: {
          readonly sandboxId: SandboxId;
          readonly externalId: string;
          /** The provider event that made sbx look; null for the reconcile. */
          readonly providerEventId: string | null;
        }) {
          const { sandboxId, externalId } = input;
          const [storedSandbox] = yield* database
            .select()
            .from(tables.sandboxes)
            .where(eq(tables.sandboxes.id, sandboxId))
            .pipe(Effect.orDie);
          if (storedSandbox === undefined) return;
          const sandboxRecord = yield* readRecord(storedSandbox);
          const providerClient = yield* connection.clientFor(storedSandbox.connectionId);
          const providerSandboxState = yield* providerClient
            .state(externalId)
            .pipe(
              Effect.retry({ schedule: OBSERVATION_RETRY, while: ({ retryable }) => retryable }),
            );
          const observation = Option.getOrElse(
            providerSandboxState,
            (): ProviderSandboxObservation => ProviderSandboxObservations.Gone,
          );
          if (isInOperation(sandboxRecord)) {
            // The state the operation's success leads to, from the machine: what it may be waiting for.
            const waitTarget = SandboxMachine[sandboxRecord.state][SandboxEvents.Succeeded];
            if (!isWaitTarget(waitTarget)) return;
            const endsWait =
              observation === waitTarget ||
              observation === ProviderSandboxObservations.Failed ||
              observation === ProviderSandboxObservations.Gone;
            if (!endsWait) return;
            const instanceId = yield* outbox.runningInstanceOf(sandboxQueueOf(sandboxId));
            if (Option.isNone(instanceId)) return;
            return yield* signalProvider(
              instanceId.value,
              { operationId: sandboxRecord.operationId, waitTarget, externalId },
              observation,
            );
          }
          const actor = Option.match(Option.fromNullishOr(input.providerEventId), {
            onNone: () => Actor.Job(),
            onSome: (providerEventId) => Actor.Provider({ providerEventId }),
          });
          // A pause or resume by the provider runs as our own operation, whose step finds the VM
          // already there and succeeds without calling the provider; the machine decides whether
          // the observation changes anything at all.
          const operationId = newOperationId();
          yield* Effect.gen(function* () {
            const observedSandbox = yield* sandboxStore.applyEvent({
              sandboxId,
              sandboxEvent: SandboxEvent[Observed]({ externalId, observation, operationId }),
              actor,
              atRevision: storedSandbox.revision,
            });
            if (
              Option.isNone(observedSandbox) ||
              observedSandbox.value.revision === storedSandbox.revision
            ) {
              return;
            }
            yield* Effect.logInfo("The provider changed a sandbox's VM", {
              sandboxId,
              externalId,
              observation,
              state: observedSandbox.value.state,
            });
            if (observedSandbox.value.operationId === operationId) {
              yield* sandboxStore.startOperation(observedSandbox.value, operationId);
            }
          }).pipe(outbox.withTransaction);
        },
        Effect.catchTag(["ObservationOutdated", "SandboxNotFound"], () => Effect.void),
        Effect.catchTag(
          ["CommandNotAllowed", "StaleOperation", "OutcomeNotPossible", "RevisionConflict"],
          Effect.die,
        ),
      );

      return { observeProviderSandbox };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(Database.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Outbox.layer),
  );
}
