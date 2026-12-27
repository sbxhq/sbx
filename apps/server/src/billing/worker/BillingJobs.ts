import { newId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Outbox } from "../../outbox/Outbox.ts";
import {
  BillingSync,
  BillingSyncJob,
  BillingTrial,
  BillingTrialJob,
  billingQueueOf,
} from "../messages.ts";
import { BillingPlan } from "../BillingPlan.ts";
import { Polar } from "../Polar.ts";

/**
 * Every subscription read again from Polar each hour: an event Polar couldn't deliver, or one that
 * arrived while the webhook had no secret, is caught up within the hour. So is a trial that didn't
 * start.
 */
export class BillingJobs extends Context.Service<BillingJobs>()(
  "@sbx/server/billing/worker/BillingJobs",
  {
    make: Effect.gen(function* () {
      const polar = yield* Polar;
      const billingPlan = yield* BillingPlan;
      const outbox = yield* Outbox;

      const reconcile = Effect.fn("BillingJobs.reconcile")(function* () {
        const toSync = new Set(yield* billingPlan.recordedOrganizations);
        for (const organizationId of yield* polar.subscribedOrganizations) {
          toSync.add(organizationId);
        }
        const reconcileId = newId("reconcile");
        yield* Effect.forEach(
          toSync,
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
          yield* billingPlan.trialCandidates,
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

      return { reconcile };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(BillingPlan.layer),
    Layer.provide(Polar.layer),
    Layer.provide(Outbox.layer),
  );
}
