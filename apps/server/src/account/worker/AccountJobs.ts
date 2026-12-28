import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { minuteOf } from "../../cron.ts";
import { OrganizationDeletionStore } from "../OrganizationDeletionStore.ts";

/** The scheduled side of deleting accounts. */
export class AccountJobs extends Context.Service<AccountJobs>()(
  "@sbx/server/account/worker/AccountJobs",
  {
    make: Effect.gen(function* () {
      const organizationDeletionStore = yield* OrganizationDeletionStore;

      const anyOrganizationDeletions = organizationDeletionStore.pending.pipe(
        Effect.map((pending) => pending.length > 0),
      );

      /** Another pass over each organization being deleted, once a minute. */
      const resumeOrganizationDeletions = Effect.fn("AccountJobs.resumeOrganizationDeletions")(
        function* () {
          const minute = minuteOf(DateTime.toEpochMillis(yield* DateTime.now));
          yield* Effect.forEach(
            yield* organizationDeletionStore.pending,
            (organizationId) => organizationDeletionStore.resume(organizationId, minute),
            { discard: true },
          );
        },
      );

      return { anyOrganizationDeletions, resumeOrganizationDeletions };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(OrganizationDeletionStore.layer));
}
