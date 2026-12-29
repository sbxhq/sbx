import { type CurrentUser, OrganizationNotFound } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AuthStore } from "../../auth/AuthStore.ts";
import { BillingPlan } from "../../billing/BillingPlan.ts";

export class Account extends Context.Service<Account>()("@sbx/server/account/api/Account", {
  make: Effect.gen(function* () {
    const authStore = yield* AuthStore;
    const billingPlan = yield* BillingPlan;
    const me = Effect.fn("Account.me")(function* (currentUser: CurrentUser["Service"]) {
      const memberOf = yield* Effect.forEach(
        yield* authStore.organizationsOf(currentUser.userId),
        (organization) =>
          billingPlan
            .shownPlanOf(organization.id)
            .pipe(
              Effect.map(({ plan, trialStarting }) => ({ ...organization, plan, trialStarting })),
            ),
        { concurrency: "unbounded" },
      );
      const currentOrganization = memberOf.find(
        (organization) => organization.id === currentUser.organizationId,
      );
      if (currentOrganization === undefined) {
        return yield* new OrganizationNotFound({
          message: "Your active organization no longer exists.",
        });
      }
      return {
        user: { id: currentUser.userId, name: currentUser.name, email: currentUser.email },
        currentOrganization,
        role: currentUser.role,
        organizations: memberOf,
      };
    });
    return { me };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(AuthStore.layer),
    Layer.provide(BillingPlan.layer),
  );
}
