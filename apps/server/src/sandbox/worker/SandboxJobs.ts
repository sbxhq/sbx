import {
  type ConnectionId,
  newId,
  type OrganizationId,
  SANDBOX_HOME,
  SandboxId,
  SandboxStates,
} from "@sbx/contract";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { BillingPlan } from "../../billing/BillingPlan.ts";
import { Connection } from "../../connection/Connection.ts";
import { Database } from "../../database/Database.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import probeActivityScript from "../operation/scripts/probe-activity.sh" with { type: "text" };
import {
  SandboxDestroyLeaks,
  SandboxDestroyLeaksJob,
  SandboxObserve,
  SandboxObserveJob,
  sandboxObservationQueueOf,
  sandboxQueueOf,
} from "../messages.ts";
import { isInOperation, readRecord } from "../SandboxRecord.ts";
import { Actor, SandboxStore } from "../SandboxStore.ts";
import * as tables from "../schema.ts";

type UnusedSandbox = {
  readonly id: SandboxId;
  readonly revision: number;
  readonly connectionId: ConnectionId;
  readonly externalId: string | null;
  readonly lastActiveAt: Date | null;
  readonly updatedAt: Date;
};

/** What `probe-activity.sh` answers. */
const VmActivity = Schema.Struct({
  cpuSeconds: Schema.Finite,
  windowSeconds: Schema.Finite,
  heldForSeconds: Schema.Finite,
});
type VmActivity = typeof VmActivity.Type;
const decodeVmActivity = Schema.decodeUnknownOption(Schema.fromJsonString(VmActivity));

/**
 * Above this share of one CPU, averaged since the last probe, something works: harnesses waiting on
 * their person measured under 0.4%, agents reading a model's answer over 0.9% (docs/design.md).
 */
const WORKING_CPU_SHARE = 0.005;

const isWorking = (vmActivity: VmActivity) =>
  vmActivity.heldForSeconds > 0 ||
  vmActivity.cpuSeconds >= WORKING_CPU_SHARE * vmActivity.windowSeconds;

/** Past this, a VM that hasn't answered is paused as one nothing works in. */
const PROBE_TIMEOUT = Duration.seconds(45);

const PROBE_CONCURRENCY = 16;

export class SandboxJobs extends Context.Service<SandboxJobs>()(
  "@sbx/server/sandbox/worker/SandboxJobs",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const connection = yield* Connection;
      const sandboxStore = yield* SandboxStore;
      const billingPlan = yield* BillingPlan;
      const outbox = yield* Outbox;

      /**
       * The reconcile's leak search for one connection: the labelled VMs at its provider that no
       * sandbox records as its own. Queue cleanup with the sandbox's operations so a new VM
       * isn't mistaken for a leak. Deleted sandboxes have no operation left to race.
       */
      const findLeakedProviderSandboxes = Effect.fnUntraced(function* (storedConnection: {
        readonly id: ConnectionId;
        readonly organizationId: OrganizationId;
      }) {
        const providerClient = yield* connection.clientFor(storedConnection.id);
        const labelledSandboxes = yield* providerClient.labelledSandboxes;
        const recordedSandboxes = yield* database
          .select({ externalId: tables.sandboxes.externalId })
          .from(tables.sandboxes)
          .where(
            and(
              eq(tables.sandboxes.connectionId, storedConnection.id),
              isNotNull(tables.sandboxes.externalId),
            ),
          )
          .pipe(Effect.orDie);
        const recordedExternalIds = new Set(
          recordedSandboxes.map((recordedSandbox) => recordedSandbox.externalId),
        );
        const leakingSandboxIds = new Set(
          labelledSandboxes
            .filter((labelledSandbox) => !recordedExternalIds.has(labelledSandbox.externalId))
            .flatMap((labelledSandbox) =>
              Option.toArray(Schema.decodeOption(SandboxId)(labelledSandbox.sandboxId)),
            ),
        );
        const reconcileId = newId("reconcile");
        // One sandbox's failure is logged and doesn't stop the others.
        yield* Effect.forEach(
          leakingSandboxIds,
          Effect.fnUntraced(
            function* (sandboxId: SandboxId) {
              const [storedSandbox] = yield* database
                .select()
                .from(tables.sandboxes)
                .where(eq(tables.sandboxes.id, sandboxId))
                .pipe(Effect.orDie);
              if (storedSandbox === undefined) {
                const [recordedEvent] = yield* database
                  .select({ id: tables.sandboxEvents.id })
                  .from(tables.sandboxEvents)
                  .where(
                    and(
                      eq(tables.sandboxEvents.sandboxId, sandboxId),
                      eq(tables.sandboxEvents.organizationId, storedConnection.organizationId),
                    ),
                  )
                  .limit(1)
                  .pipe(Effect.orDie);
                if (recordedEvent === undefined) return;
                yield* Effect.logWarning("Destroying the VMs of a deleted sandbox", { sandboxId });
                return yield* providerClient.destroyLeaks({ sandboxId });
              }
              if (storedSandbox.connectionId !== storedConnection.id) return;
              // In the sandbox's own queue, so it never runs beside the sandbox's operation.
              yield* outbox.enqueue(SandboxDestroyLeaksJob, {
                queue: sandboxQueueOf(sandboxId),
                deduplicationKey: `${reconcileId}:${sandboxId}`,
                organizationId: storedSandbox.organizationId,
                payload: SandboxDestroyLeaks.make({ sandboxId }),
              });
            },
            (destroyLeaks, sandboxId) =>
              destroyLeaks.pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Destroying a sandbox's leaked VMs failed", {
                    sandboxId,
                    cause,
                  }),
                ),
              ),
          ),
          { discard: true },
        );
      });

      /**
       * A label sbx never recorded for the connection's organization (another install sharing the
       * provider account) is left alone. A sandbox in an operation is skipped: its operation reads
       * the VM and removes its leaks itself.
       */
      const reconcile = Effect.gen(function* () {
        const stableSandboxes = yield* database
          .select({
            id: tables.sandboxes.id,
            organizationId: tables.sandboxes.organizationId,
            externalId: tables.sandboxes.externalId,
          })
          .from(tables.sandboxes)
          .where(
            and(
              inArray(tables.sandboxes.state, [SandboxStates.Running, SandboxStates.Paused]),
              isNotNull(tables.sandboxes.externalId),
            ),
          )
          .pipe(Effect.orDie);
        const reconcileId = newId("reconcile");
        yield* Effect.forEach(
          stableSandboxes,
          (stableSandbox) => {
            if (stableSandbox.externalId === null) return Effect.void;
            return outbox
              .enqueue(SandboxObserveJob, {
                queue: sandboxObservationQueueOf(stableSandbox.id),
                deduplicationKey: `${reconcileId}:${stableSandbox.id}`,
                organizationId: stableSandbox.organizationId,
                payload: SandboxObserve.make({
                  sandboxId: stableSandbox.id,
                  externalId: stableSandbox.externalId,
                  providerEventId: null,
                }),
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Reconciling a sandbox failed", {
                    sandboxId: stableSandbox.id,
                    cause,
                  }),
                ),
              );
          },
          { discard: true },
        );
        const allConnections = yield* connection.allConnections();
        yield* Effect.forEach(
          allConnections,
          (storedConnection) =>
            findLeakedProviderSandboxes(storedConnection).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Looking for a connection's leaked VMs failed", {
                  connectionId: storedConnection.id,
                  cause,
                }),
              ),
            ),
          { discard: true },
        );
      }).pipe(Effect.withSpan("SandboxJobs.reconcile"));

      /**
       * An operation in progress owns its VM and cleans up its own leaks.
       */
      const destroySandboxLeaks = Effect.fn("SandboxJobs.destroySandboxLeaks")(function* (
        sandboxId: SandboxId,
      ) {
        const [storedSandbox] = yield* database
          .select()
          .from(tables.sandboxes)
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        if (storedSandbox === undefined) return;
        const sandboxRecord = yield* readRecord(storedSandbox);
        if (isInOperation(sandboxRecord)) return;
        const providerClient = yield* connection.clientFor(storedSandbox.connectionId);
        yield* Effect.logWarning("Destroying a sandbox's leaked VMs", { sandboxId });
        const kept = sandboxRecord.externalId;
        if (kept === null) return yield* providerClient.destroyLeaks({ sandboxId });
        yield* providerClient.destroyLeaks({ sandboxId, keep: kept });
      });

      /** A VM that doesn't answer in time, or answers what this can't read, works on nothing. */
      const worksInVm = Effect.fnUntraced(
        function* (unusedSandbox: UnusedSandbox) {
          if (unusedSandbox.externalId === null) return false;
          const now = yield* DateTime.now;
          const lastUse = unusedSandbox.lastActiveAt ?? unusedSandbox.updatedAt;
          const unusedSeconds = Math.floor(
            (DateTime.toEpochMillis(now) - lastUse.getTime()) / 1000,
          );
          const providerClient = yield* connection.clientFor(unusedSandbox.connectionId);
          const probeResult = yield* providerClient.exec({
            externalId: unusedSandbox.externalId,
            command: probeActivityScript,
            cwd: SANDBOX_HOME,
            env: { SBX_UNUSED_SECONDS: String(unusedSeconds) },
            timeout: PROBE_TIMEOUT,
          });
          const vmActivity = decodeVmActivity(
            probeResult.outputTail.trim().split("\n").at(-1) ?? "",
          );
          if (probeResult.exitCode !== 0 || Option.isNone(vmActivity)) {
            yield* Effect.logWarning("The activity probe answered nothing", {
              sandboxId: unusedSandbox.id,
              exitCode: probeResult.exitCode,
              output: probeResult.outputTail,
            });
            return false;
          }
          const works = isWorking(vmActivity.value);
          yield* Effect.logInfo("Probed an unused sandbox", {
            sandboxId: unusedSandbox.id,
            ...vmActivity.value,
            works,
          });
          return works;
        },
        Effect.timeoutOrElse({
          duration: PROBE_TIMEOUT,
          orElse: () => Effect.logWarning("The activity probe timed out").pipe(Effect.as(false)),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("Probing an unused sandbox failed", cause).pipe(Effect.as(false)),
        ),
      );

      /**
       * Pauses a sandbox past its TTL, as sbx, the way a person's pause would: its next preview
       * request wakes it. One something works in is marked used instead, and one that changed since
       * it was read is left alone.
       */
      const pauseUnusedSandbox = Effect.fnUntraced(
        function* (unusedSandbox: UnusedSandbox) {
          if (yield* worksInVm(unusedSandbox))
            return yield* sandboxStore.markActive(unusedSandbox.id);
          yield* sandboxStore
            .applyAction({
              sandboxId: unusedSandbox.id,
              action: "pause",
              actor: Actor.Job(),
              atRevision: unusedSandbox.revision,
            })
            .pipe(
              Effect.catchTags({
                CommandNotAllowed: () => Effect.void,
                ObservationOutdated: () => Effect.void,
                SandboxNotFound: () => Effect.void,
              }),
            );
        },
        Effect.catchCause((cause) => Effect.logWarning("Pausing an unused sandbox failed", cause)),
      );

      /**
       * Pauses every running sandbox unused for longer than its TTL that nothing works in. Several
       * probes run at once, so a VM slow to answer holds up no other sandbox's pause.
       */
      const pauseUnusedSandboxes = Effect.fn("SandboxJobs.pauseUnusedSandboxes")(function* () {
        const unusedSandboxes = yield* sandboxStore.unusedPastTtl();
        yield* Effect.forEach(unusedSandboxes, pauseUnusedSandbox, {
          discard: true,
          concurrency: PROBE_CONCURRENCY,
        });
      });

      /**
       * Pauses what the organization's plan no longer runs: every sandbox of an agent session or a
       * pull request on a plan without them, and the least recently used ones past its running limit. One still
       * starting can't pause, so the job fails and its retry pauses it.
       */
      const pausePastPlan = Effect.fn("SandboxJobs.pausePastPlan")(function* (
        organizationId: OrganizationId,
      ) {
        const { limits } = yield* billingPlan.planOf(organizationId);
        const runningSandboxes = yield* sandboxStore.runningSandboxesOf(organizationId);
        const allowed = runningSandboxes.filter(
          ({ runsAgent, ofPullRequest }) =>
            (limits.codingAgents || !runsAgent) && (limits.pullRequestSandboxes || !ofPullRequest),
        );
        const kept = new Set(allowed.slice(0, limits.runningSandboxes).map(({ id }) => id));
        const pastPlan = runningSandboxes.filter(({ id }) => !kept.has(id));
        yield* Effect.forEach(
          pastPlan.filter(({ state }) => state === SandboxStates.Running),
          ({ id, revision }) =>
            sandboxStore
              .applyAction({
                sandboxId: id,
                action: "pause",
                actor: Actor.Job(),
                atRevision: revision,
              })
              .pipe(Effect.catchTag("SandboxNotFound", () => Effect.void)),
          { discard: true },
        );
        if (pastPlan.every(({ state }) => state === SandboxStates.Running)) return;
        return yield* Effect.die(
          new Error("A sandbox past the organization's plan is still starting."),
        );
      }, Effect.orDie);

      return {
        anyUnusedSandboxes: sandboxStore.anyUnusedPastTtl,
        reconcile,
        destroySandboxLeaks,
        pauseUnusedSandboxes,
        pausePastPlan,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(Database.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Outbox.layer),
  );
}
