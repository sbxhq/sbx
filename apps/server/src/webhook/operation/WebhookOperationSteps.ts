import { type OperationId, type WebhookId, WebhookSetups, WebhookStatuses } from "@sbx/contract";
import { and, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Connection } from "../../connection/Connection.ts";
import { webhookSetupOf } from "../../connection/provider/makeProviderClient.ts";
import type { ProviderWebhookRegistration } from "../../connection/provider/ProviderClient.ts";
import { newSigningSecret } from "../../connection/provider/signatures.ts";
import { connections } from "../../connection/schema.ts";
import { Database } from "../../database/Database.ts";
import { SecretStore } from "../../secret/SecretStore.ts";
import { asProviderStep, asStep } from "../../workflow/steps.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { WebhookReceiver } from "../WebhookReceiver.ts";
import { TargetWebhook } from "../WebhookOperation.ts";
import { type StoredWebhook, webhooks } from "../schema.ts";
import { signingSecretOf } from "../signingSecretOf.ts";

/** After takeover, a late operation must change neither the webhook row nor its secrets. */
export class WebhookOperationSteps extends Context.Service<WebhookOperationSteps>()(
  "@sbx/server/webhook/operation/WebhookOperationSteps",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const connection = yield* Connection;
      const webhookReceiver = yield* WebhookReceiver;
      const outbox = yield* Outbox;

      /** The webhook, while `operationId` is the operation it runs; none once another took over. */
      const readWebhookOperation = Effect.fnUntraced(
        function* (webhookId: WebhookId, operationId: OperationId) {
          const [targetWebhook] = yield* database
            .select({
              id: webhooks.id,
              organizationId: webhooks.organizationId,
              connectionId: webhooks.connectionId,
              providerId: connections.providerId,
              externalId: webhooks.externalId,
            })
            .from(webhooks)
            .innerJoin(connections, eq(connections.id, webhooks.connectionId))
            .where(and(eq(webhooks.id, webhookId), eq(webhooks.operationId, operationId)))
            .pipe(Effect.orDie);
          return Option.fromNullishOr(targetWebhook);
        },
        asStep("ReadWebhookOperation", Schema.Option(TargetWebhook)),
      );

      const holdWebhook = (webhookId: WebhookId, operationId: OperationId) =>
        database
          .select({ id: webhooks.id })
          .from(webhooks)
          .where(and(eq(webhooks.id, webhookId), eq(webhooks.operationId, operationId)))
          .for("update");

      /** Runs `secretChanges`, then writes `fields` and ends the operation, while it holds the row. */
      const finishOperation = Effect.fnUntraced(
        function* (
          webhookId: WebhookId,
          operationId: OperationId,
          fields: Partial<StoredWebhook>,
          secretChanges: Effect.Effect<void>,
        ) {
          const [heldWebhook] = yield* holdWebhook(webhookId, operationId);
          if (heldWebhook === undefined) return;
          yield* secretChanges;
          yield* database
            .update(webhooks)
            .set({ ...fields, operationId: null })
            .where(eq(webhooks.id, webhookId));
        },
        outbox.withTransaction,
        Effect.orDie,
      );

      /** The steps of one operation on `targetWebhook`. */
      const stepsFor = (targetWebhook: TargetWebhook, operationId: OperationId) => {
        const { organizationId, id: webhookId } = targetWebhook;
        const endpointUrl = webhookReceiver.urlOf(targetWebhook.connectionId);

        /**
         * The provider's webhook registration, none where sbx doesn't register (no key is needed
         * then, so a manual webhook can be removed without one).
         */
        const registrationOf = Effect.fnUntraced(function* () {
          if (webhookSetupOf(targetWebhook.providerId) !== WebhookSetups.Automatic) {
            return Option.none<ProviderWebhookRegistration>();
          }
          const providerClient = yield* connection.clientFor(targetWebhook.connectionId);
          return Option.flatMapNullishOr(
            providerClient.webhooks,
            (providerWebhooks) => providerWebhooks.registration,
          );
        });

        /**
         * Removes the webhook sbx recorded at the provider, by its id even when `SBX_API_URL`
         * changed, and every other one at this webhook's URL (left by a run that crashed before
         * recording what it registered), except `keptExternalId`.
         */
        const unregisterAll = Effect.fnUntraced(function* (
          providerWebhookRegistration: ProviderWebhookRegistration,
          keptExternalId: string | null,
        ) {
          const registered = yield* providerWebhookRegistration.list;
          const externalIds = new Set(
            registered
              .filter((providerWebhook) => providerWebhook.url === endpointUrl)
              .map((providerWebhook) => providerWebhook.externalId),
          );
          if (targetWebhook.externalId !== null) externalIds.add(targetWebhook.externalId);
          if (keptExternalId !== null) externalIds.delete(keptExternalId);
          yield* Effect.forEach(externalIds, providerWebhookRegistration.unregister, {
            discard: true,
          });
        });

        /**
         * Picks the webhook's signing secret, once, while its operation is still the webhook's;
         * false when another operation took over or a removal deleted it, so no secret is left
         * for a webhook that is gone.
         */
        const prepareSigningSecret = Effect.fnUntraced(
          function* () {
            const [heldWebhook] = yield* holdWebhook(webhookId, operationId);
            if (heldWebhook === undefined) return false;
            const secret = signingSecretOf(organizationId, webhookId);
            const storedSecret = yield* secretStore.get(...secret);
            if (Option.isSome(storedSecret)) return true;
            yield* secretStore.create(...secret, Redacted.make(newSigningSecret()));
            return true;
          },
          outbox.withTransaction,
          Effect.orDie,
          asStep("PrepareSigningSecret", Schema.Boolean),
        );

        const preparedSigningSecret = Effect.fnUntraced(function* () {
          const signingSecret = yield* secretStore
            .get(...signingSecretOf(organizationId, webhookId))
            .pipe(Effect.orDie);
          if (Option.isNone(signingSecret)) {
            return yield* Effect.die("The webhook's signing secret is gone.");
          }
          return signingSecret.value;
        });

        /**
         * Registering isn't idempotent at any provider: a run that crashed before journaling the
         * new id registers again, and the cleanup after it removes the one it lost.
         */
        const registerProviderWebhook = (
          providerWebhookRegistration: ProviderWebhookRegistration,
        ) =>
          preparedSigningSecret().pipe(
            Effect.flatMap((signingSecret) =>
              providerWebhookRegistration.register({ url: endpointUrl, signingSecret }),
            ),
            asProviderStep("RegisterProviderWebhook", Schema.String),
          );

        const removeLeakedProviderWebhooks = (
          providerWebhookRegistration: ProviderWebhookRegistration,
          keptExternalId: string,
        ) =>
          unregisterAll(providerWebhookRegistration, keptExternalId).pipe(
            asProviderStep("RemoveLeakedProviderWebhooks", Schema.Void),
          );

        const removeProviderWebhook = (providerWebhookRegistration: ProviderWebhookRegistration) =>
          unregisterAll(providerWebhookRegistration, null).pipe(
            asProviderStep("RemoveProviderWebhook", Schema.Void),
          );

        const recordRegistered = (registered: {
          readonly externalId: string;
          readonly error: string | null;
        }) =>
          finishOperation(
            webhookId,
            operationId,
            { status: WebhookStatuses.Registered, ...registered },
            Effect.void,
          ).pipe(asStep("RecordRegistered", Schema.Void));

        /** Records why registering failed: `not_registered` without a secret, to be removed and added again. */
        const recordRegistrationFailed = (message: string) =>
          finishOperation(
            webhookId,
            operationId,
            { status: WebhookStatuses.NotRegistered, error: message },
            secretStore
              .delete(...signingSecretOf(organizationId, webhookId))
              .pipe(Effect.orDie, Effect.andThen(webhookReceiver.forgetSigningSecret(webhookId))),
          ).pipe(asStep("RecordRegistrationFailed", Schema.Void));

        /** Deletes the webhook's secret, then its row, while its operation is still the webhook's. */
        const recordRemoved = Effect.fnUntraced(
          function* () {
            const [heldWebhook] = yield* holdWebhook(webhookId, operationId);
            if (heldWebhook === undefined) return;
            yield* secretStore.delete(...signingSecretOf(organizationId, webhookId));
            yield* webhookReceiver.forgetSigningSecret(webhookId);
            yield* database.delete(webhooks).where(eq(webhooks.id, webhookId));
          },
          outbox.withTransaction,
          Effect.orDie,
          asStep("RecordRemoved", Schema.Void),
        );

        /** Records why a removal failed; the webhook stays as it was before. */
        const recordRemovalFailed = Effect.fnUntraced(
          function* (message: string) {
            const signingSecret = yield* secretStore
              .get(...signingSecretOf(organizationId, webhookId))
              .pipe(Effect.orDie);
            const status = Option.match(signingSecret, {
              onNone: () => WebhookStatuses.NotRegistered,
              onSome: () => WebhookStatuses.Registered,
            });
            yield* finishOperation(
              webhookId,
              operationId,
              { status, error: `Removing failed: ${message}` },
              Effect.void,
            );
          },
          asStep("RecordRemovalFailed", Schema.Void),
        );

        return {
          registrationOf,
          prepareSigningSecret,
          registerProviderWebhook,
          removeLeakedProviderWebhooks,
          removeProviderWebhook,
          recordRegistered,
          recordRegistrationFailed,
          recordRemoved,
          recordRemovalFailed,
        };
      };

      return { readWebhookOperation, stepsFor };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(WebhookReceiver.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(Outbox.layer),
  );
}
