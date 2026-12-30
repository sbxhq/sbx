import { newId, type OrganizationId, PLAN_LIMITS, Plans } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";

import { AgentAccount } from "../../agent/AgentAccount.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { SandboxJobs } from "../../sandbox/worker/SandboxJobs.ts";
import {
  BillingSync,
  BillingSyncJob,
  BillingTrial,
  BillingTrialJob,
  billingQueueOf,
  PlanCleanup,
  PlanCleanupJob,
  planCleanupQueueOf,
} from "../messages.ts";
import { BillingPlan } from "../BillingPlan.ts";
import { Polar } from "../Polar.ts";

/**
 * An hour's reconcile runs in as many parts, each with its own organizations. Polar limits requests
 * per minute, and reading everyone at once goes past it: every call then fails, a payment's sync
 * and a new checkout with it.
 */
const RECONCILE_PARTS = 12;
const PART_MILLISECONDS = Duration.toMillis(Duration.hours(1)) / RECONCILE_PARTS;

const partOf = (organizationId: OrganizationId) =>
  Math.abs(Hash.string(organizationId)) % RECONCILE_PARTS;

/**
 * Every subscription read again from Polar each hour: an event Polar couldn't deliver, or one that
 * arrived while the webhook had no secret, is caught up within the hour. So is a trial that didn't
 * start, and a cleanup of an ended plan that gave up.
 */
export class BillingJobs extends Context.Service<BillingJobs>()(
  "@sbx/server/billing/worker/BillingJobs",
  {
    make: Effect.gen(function* () {
      const polar = yield* Polar;
      const billingPlan = yield* BillingPlan;
      const outbox = yield* Outbox;
      const sandboxJobs = yield* SandboxJobs;
      const sandboxStore = yield* SandboxStore;
      const agentAccount = yield* AgentAccount;

      /** Records the organization's subscription, and on Free sends the cleanup of what it had. */
      const syncOrganization = Effect.fn("BillingJobs.syncOrganization")(function* (
        organizationId: OrganizationId,
      ) {
        yield* billingPlan.syncSubscription(organizationId);
        if ((yield* billingPlan.planOf(organizationId)).plan !== Plans.Free) return;
        yield* outbox.enqueue(PlanCleanupJob, {
          queue: planCleanupQueueOf(organizationId),
          deduplicationKey: newId("reconcile"),
          organizationId: null,
          payload: PlanCleanup.make({ organizationId }),
        });
      });

      /**
       * Takes away what an organization had on the plan that ended: its agent accounts go with their
       * keys, and agent sessions and sandboxes past the running limit pause. Not while Polar still
       * retries a declined card, since the plan comes back once a retry succeeds.
       */
      const cleanUpPlan = Effect.fn("BillingJobs.cleanUpPlan")(function* (
        organizationId: OrganizationId,
      ) {
        const { plan, limits } = yield* billingPlan.planOf(organizationId);
        if (plan !== Plans.Free) return;
        if (yield* polar.retriesPayment(organizationId)) return;
        if (!limits.codingAgents) yield* agentAccount.removeAccountsOf({ organizationId });
        yield* sandboxJobs.pausePastPlan(organizationId);
      });

      const reconcile = Effect.fn("BillingJobs.reconcile")(function* (scheduledTime: number) {
        const part = Math.floor(scheduledTime / PART_MILLISECONDS) % RECONCILE_PARTS;
        const toSync = new Set(yield* billingPlan.recordedOrganizations);
        for (const organizationId of yield* polar.subscribedOrganizations) {
          toSync.add(organizationId);
        }
        // An ended plan leaves no row to find it by, only what its cleanup hasn't closed yet.
        const { runningSandboxes } = PLAN_LIMITS[Plans.Free];
        for (const organizationId of [
          ...(yield* agentAccount.organizationsWithAccounts),
          ...(yield* sandboxStore.organizationsRunningPast(runningSandboxes)),
        ]) {
          toSync.add(organizationId);
        }
        const reconcileId = newId("reconcile");
        yield* Effect.forEach(
          [...toSync].filter((organizationId) => partOf(organizationId) === part),
          (organizationId) =>
            outbox.enqueue(BillingSyncJob, {
              queue: billingQueueOf(organizationId),
              deduplicationKey: `${reconcileId}:${organizationId}`,
              // None, as in BillingEvents: it may be a team that doesn't exist yet.
              organizationId: null,
              payload: BillingSync.make({ organizationId }),
            }),
          { discard: true },
        );
        // A trial whose job was never stored, as when sign-up enqueued nothing.
        yield* Effect.forEach(
          (yield* billingPlan.trialCandidates).filter(
            ({ organizationId }) => partOf(organizationId) === part,
          ),
          ({ organizationId }) =>
            outbox.enqueue(BillingTrialJob, {
              queue: billingQueueOf(organizationId),
              deduplicationKey: `${reconcileId}:trial:${organizationId}`,
              organizationId: null,
              payload: BillingTrial.make({ organizationId }),
            }),
          { discard: true },
        );
      });

      return { reconcile, syncOrganization, cleanUpPlan };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(BillingPlan.layer),
    Layer.provide(Polar.layer),
    Layer.provide(SandboxJobs.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(AgentAccount.layer),
    Layer.provide(Outbox.layer),
  );
}
