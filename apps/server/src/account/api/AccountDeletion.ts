import {
  AccountDeletionLinkInvalid,
  AccountDeletionRefused,
  type CurrentUser,
  PLAN_NAMES,
  planRenews,
  type UserId,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentAccount } from "../../agent/AgentAccount.ts";
import { Auth } from "../../auth/Auth.ts";
import { AuthStore } from "../../auth/AuthStore.ts";
import { BillingPlan } from "../../billing/BillingPlan.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { OrganizationDeletionRequest } from "./OrganizationDeletionRequest.ts";

/**
 * Deleting a person's account: their personal organization goes with everything in it. They leave
 * or delete each of their teams first, so a deletion never decides anything about a team. The
 * design is in `docs/design.md`, "Deleting an account".
 */
export class AccountDeletion extends Context.Service<AccountDeletion>()(
  "@sbx/server/account/api/AccountDeletion",
  {
    make: Effect.gen(function* () {
      const auth = yield* Auth;
      const authStore = yield* AuthStore;
      const billingPlan = yield* BillingPlan;
      const agentAccount = yield* AgentAccount;
      const sandboxStore = yield* SandboxStore;
      const organizationDeletionRequest = yield* OrganizationDeletionRequest;

      /** The personal organization that goes with the person; or why they can't go yet. */
      const planFor = Effect.fn("AccountDeletion.planFor")(function* (userId: UserId) {
        const memberOf = yield* authStore.organizationsOf(userId);
        const teams = memberOf
          .filter((organization) => !organization.personal)
          .map(({ id, name, slug }) => ({ id, name, slug }));
        const personalOrganizationIds = memberOf
          .filter((organization) => organization.personal)
          .map((organization) => organization.id);
        let paidPlanRefusal: string | null = null;
        for (const organizationId of personalOrganizationIds) {
          const subscription = yield* billingPlan.currentSubscription(organizationId);
          if (subscription === null || !planRenews(subscription)) continue;
          paidPlanRefusal = `Your personal organization still pays for ${PLAN_NAMES[subscription.plan]}. Cancel it under Plan and billing first; you can delete your account right after.`;
        }
        return { teams, personalOrganizationIds, paidPlanRefusal };
      });

      const check = Effect.fn("AccountDeletion.check")(function* (userId: UserId) {
        const { teams, paidPlanRefusal } = yield* planFor(userId);
        return { teams, refusal: paidPlanRefusal };
      });

      /**
       * Everything that must start before the person goes, then the person. Each part is safe to
       * run again, so a request that failed halfway is finished by the next with the same link.
       */
      const deleteAccount = Effect.fn("AccountDeletion.deleteAccount")(function* (
        currentUser: CurrentUser["Service"],
        token: string,
      ) {
        const { userId } = currentUser;
        const invalidLink = new AccountDeletionLinkInvalid({
          message:
            "This link has expired or was already used. Ask for a new one under Settings, in Profile.",
        });
        if ((yield* auth.deletionTokenOwner(token)) !== userId) return yield* invalidLink;
        const { teams, personalOrganizationIds, paidPlanRefusal } = yield* planFor(userId);
        if (teams.length > 0) {
          return yield* new AccountDeletionRefused({
            message: `You are still in ${teams.map((team) => team.name).join(", ")}. Leave each team first, or delete the ones you are the last member of.`,
          });
        }
        if (paidPlanRefusal !== null) {
          return yield* new AccountDeletionRefused({ message: paidPlanRefusal });
        }
        // Their controllers stop now; the rows would otherwise go with the user, keys left behind.
        yield* agentAccount.removeAccountsOf({ userId });
        yield* Effect.forEach(personalOrganizationIds, organizationDeletionRequest.request, {
          discard: true,
        });
        // Teams they were in before keep the history of what they did, but no longer who did it.
        yield* sandboxStore.forgetActor(userId);
        if (!(yield* auth.deleteUser(userId, token))) return yield* invalidLink;
        yield* Effect.logInfo("An account was deleted", { userId });
      });

      return { check, deleteAccount };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(AgentAccount.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(OrganizationDeletionRequest.layer),
  );
}
