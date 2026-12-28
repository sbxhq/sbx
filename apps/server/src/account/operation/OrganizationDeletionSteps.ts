import type { OrganizationId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { AgentAccount } from "../../agent/AgentAccount.ts";
import { AuthStore } from "../../auth/AuthStore.ts";
import { BillingPlan } from "../../billing/BillingPlan.ts";
import { Connection } from "../../connection/Connection.ts";
import { DeadLetter } from "../../dead-letter/DeadLetter.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { Repository } from "../../repository/Repository.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { organizationSecretPath } from "../../secret/fields.ts";
import { SecretStore } from "../../secret/SecretStore.ts";
import { ServiceAccount } from "../../service/ServiceAccount.ts";
import { WebhookReceiver } from "../../webhook/WebhookReceiver.ts";
import { asStep } from "../../workflow/steps.ts";
import {
  ABANDONED_AFTER,
  OrganizationDeletionState,
  OrganizationDeletionWait,
} from "../OrganizationDeletion.ts";
import { OrganizationDeletionStore } from "../OrganizationDeletionStore.ts";

/**
 * The steps of one pass over an organization being deleted. Each removes through the feature that
 * owns it, as a person removing it would, so its keys, images and provider records go too; each is
 * safe to run again, as a removal of what is gone removes nothing.
 */
export class OrganizationDeletionSteps extends Context.Service<OrganizationDeletionSteps>()(
  "@sbx/server/account/operation/OrganizationDeletionSteps",
  {
    make: Effect.gen(function* () {
      const organizationDeletionStore = yield* OrganizationDeletionStore;
      const sandboxStore = yield* SandboxStore;
      const deadLetter = yield* DeadLetter;
      const webhookReceiver = yield* WebhookReceiver;
      const repository = yield* Repository;
      const serviceAccount = yield* ServiceAccount;
      const connection = yield* Connection;
      const agentAccount = yield* AgentAccount;
      const billingPlan = yield* BillingPlan;
      const secretStore = yield* SecretStore;
      const authStore = yield* AuthStore;
      const outbox = yield* Outbox;

      const readState = Effect.fn("OrganizationDeletionSteps.readState")(
        function* (organizationId: OrganizationId) {
          const requestedAt = yield* organizationDeletionStore.requestedAt(organizationId);
          if (requestedAt === null) return "gone" as const;
          if ((yield* authStore.countMembers(organizationId)) === 0) return "ready" as const;
          const waited = DateTime.toEpochMillis(yield* DateTime.now) - requestedAt.getTime();
          if (waited > Duration.toMillis(ABANDONED_AFTER)) return "abandoned" as const;
          return "waitingForMembers" as const;
        },
        asStep("ReadOrganizationDeletion", OrganizationDeletionState),
      );

      /** The person stayed: what was deleted stays deleted, and the organization is theirs again. */
      const cancel = (organizationId: OrganizationId) =>
        organizationDeletionStore
          .finish(organizationId)
          .pipe(asStep("CancelOrganizationDeletion", Schema.Void));

      /**
       * Starts what has to finish before the rest can go: every sandbox's delete, and a retry of
       * each cleanup parked as a dead letter. Their webhooks' removal started with the request.
       */
      const startDeletes = Effect.fn("OrganizationDeletionSteps.startDeletes")(
        function* (organizationId: OrganizationId) {
          const sandboxes = yield* sandboxStore.deleteSandboxesOf(organizationId);
          const parkedCleanups = yield* deadLetter.list(organizationId);
          yield* Effect.forEach(
            parkedCleanups.filter(({ retrying }) => !retrying),
            ({ id }) => deadLetter.requestRetry(organizationId, id).pipe(Effect.orDie),
            { discard: true },
          );
          const webhooks = yield* webhookReceiver.countWebhooksOf(organizationId);
          return OrganizationDeletionWait.make({
            sandboxes,
            deadLetters: parkedCleanups.length,
            webhooks,
          });
        },
        asStep("StartDeletes", OrganizationDeletionWait),
      );

      const removeRepositories = Effect.fn("OrganizationDeletionSteps.removeRepositories")(
        function* (organizationId: OrganizationId) {
          const organizationRepositories = yield* repository.list(organizationId);
          yield* Effect.forEach(
            organizationRepositories,
            ({ id }) => repository.remove(organizationId, id).pipe(Effect.orDie),
            { discard: true },
          );
        },
        asStep("RemoveRepositories", Schema.Void),
      );

      const removeServiceAccounts = Effect.fn("OrganizationDeletionSteps.removeServiceAccounts")(
        function* (organizationId: OrganizationId) {
          const serviceAccounts = yield* serviceAccount.list(organizationId);
          yield* Effect.forEach(
            serviceAccounts,
            ({ id }) => serviceAccount.remove(organizationId, id).pipe(Effect.orDie),
            { discard: true },
          );
        },
        asStep("RemoveServiceAccounts", Schema.Void),
      );

      /** After the repositories, whose templates are images on these connections. */
      const removeConnections = Effect.fn("OrganizationDeletionSteps.removeConnections")(
        function* (organizationId: OrganizationId) {
          const connections = yield* connection.list(organizationId);
          yield* Effect.forEach(
            connections,
            ({ id }) => connection.remove(organizationId, id).pipe(Effect.orDie),
            { discard: true },
          );
        },
        asStep("RemoveConnections", Schema.Void),
      );

      /** The organization's own accounts; its members' went with their accounts. */
      const removeAgentAccounts = (organizationId: OrganizationId) =>
        agentAccount
          .removeAccountsOf({ organizationId })
          .pipe(asStep("RemoveAgentAccounts", Schema.Void));

      const forgetCustomer = (organizationId: OrganizationId) =>
        billingPlan
          .forgetCustomer(organizationId)
          .pipe(Effect.orDie, asStep("ForgetCustomer", Schema.Void));

      /** Whatever secret a removal left behind goes with its folder. */
      const deleteSecretFolder = (organizationId: OrganizationId) =>
        secretStore
          .deleteFolder(organizationSecretPath(organizationId))
          .pipe(Effect.orDie, asStep("DeleteSecretFolder", Schema.Void));

      /**
       * The history, the record of the deletion and the organization with its members and
       * invitations, together. A row another feature still holds refuses it by its foreign key.
       */
      const deleteOrganization = Effect.fn("OrganizationDeletionSteps.deleteOrganization")(
        function* (organizationId: OrganizationId) {
          yield* sandboxStore.deleteHistoryOf(organizationId);
          yield* organizationDeletionStore.finish(organizationId);
          yield* authStore.deleteOrganization(organizationId);
        },
        outbox.withTransaction,
        asStep("DeleteOrganization", Schema.Void),
      );

      return {
        readState,
        cancel,
        startDeletes,
        removeRepositories,
        removeServiceAccounts,
        removeConnections,
        removeAgentAccounts,
        forgetCustomer,
        deleteSecretFolder,
        deleteOrganization,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(OrganizationDeletionStore.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(DeadLetter.layer),
    Layer.provide(WebhookReceiver.layer),
    Layer.provide(Repository.layer),
    Layer.provide(ServiceAccount.layer),
    Layer.provide(Connection.layer),
    Layer.provide(AgentAccount.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(Outbox.layer),
  );
}
