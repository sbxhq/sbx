import {
  type AddWebhook,
  type ConnectionId,
  newId,
  newOperationId,
  type OrganizationId,
  type ProviderId,
  WebhookId,
  WebhookBusy,
  WebhookNotFound,
  type WebhookSetup,
  WebhookSetupNotOffered,
  WebhookSetups,
  type WebhookStatus,
  WebhookStatuses,
} from "@sbx/contract";
import { and, asc, eq, type SQL } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Connection } from "../../connection/Connection.ts";
import { webhookSetupOf } from "../../connection/provider/makeProviderClient.ts";
import { connections, providers } from "../../connection/schema.ts";
import { Database } from "../../database/Database.ts";
import { SecretStore } from "../../secret/SecretStore.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { WebhookReceiver } from "../WebhookReceiver.ts";
import {
  type WebhookAction,
  WebhookActions,
  WebhookOperation,
  WebhookOperationJob,
} from "../WebhookOperation.ts";
import { webhooks } from "../schema.ts";
import { signingSecretOf } from "../signingSecretOf.ts";

const decodeWebhookId = Schema.decodeSync(WebhookId);

/**
 * After this long `registering` or `removing`, a person may start over: a workflow's provider calls
 * give up after a few minutes, so one still running this long is gone.
 */
const STUCK_AFTER = Duration.minutes(15);

const isStuck = (updatedAt: Date, now: DateTime.Utc) =>
  DateTime.toEpochMillis(now) - updatedAt.getTime() > Duration.toMillis(STUCK_AFTER);

const STATUS_DURING = {
  [WebhookActions.Register]: WebhookStatuses.Registering,
  [WebhookActions.Remove]: WebhookStatuses.Removing,
} as const;

const isInFlight = (webhookStatus: WebhookStatus) =>
  webhookStatus === WebhookStatuses.Registering || webhookStatus === WebhookStatuses.Removing;

/**
 * A request never calls the provider: it records `registering` or `removing` and stores the
 * workflow's message in the same transaction, and the workflow's steps are safe to run again.
 */
export class Webhook extends Context.Service<Webhook>()("@sbx/server/webhook/api/Webhook", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const secretStore = yield* SecretStore;
    const connection = yield* Connection;
    const outbox = yield* Outbox;
    const { urlOf: endpointUrlOf, forgetSigningSecret } = yield* WebhookReceiver;

    const findWebhooks = (where: SQL | undefined) =>
      database
        .select({
          id: webhooks.id,
          connectionId: webhooks.connectionId,
          providerId: connections.providerId,
          providerName: providers.name,
          status: webhooks.status,
          lastEventAt: webhooks.lastEventAt,
          lastRefusedAt: webhooks.lastRefusedAt,
          lastRefusal: webhooks.lastRefusal,
          lastRefusalCause: webhooks.lastRefusalCause,
          error: webhooks.error,
          updatedAt: webhooks.updatedAt,
        })
        .from(webhooks)
        .innerJoin(connections, eq(connections.id, webhooks.connectionId))
        .innerJoin(providers, eq(providers.id, connections.providerId))
        .where(where)
        .orderBy(asc(webhooks.createdAt))
        .pipe(Effect.orDie);

    type FoundWebhook = Effect.Success<ReturnType<typeof findWebhooks>>[number];

    const detailsOf = (foundWebhook: FoundWebhook) => ({
      id: foundWebhook.id,
      connectionId: foundWebhook.connectionId,
      setup: webhookSetupOf(foundWebhook.providerId),
      status: foundWebhook.status,
      endpointUrl: endpointUrlOf(foundWebhook.connectionId),
      lastEventAt: foundWebhook.lastEventAt,
      lastRefusedAt: foundWebhook.lastRefusedAt,
      lastRefusal: foundWebhook.lastRefusal,
      lastRefusalCause: foundWebhook.lastRefusalCause,
      error: foundWebhook.error,
    });

    const list = Effect.fn("Webhook.list")(function* (organizationId: OrganizationId) {
      const organizationWebhooks = yield* findWebhooks(eq(webhooks.organizationId, organizationId));
      return organizationWebhooks.map(detailsOf);
    });

    const findByConnection = Effect.fnUntraced(function* (connectionId: ConnectionId) {
      const [connectionWebhook] = yield* findWebhooks(eq(webhooks.connectionId, connectionId));
      if (connectionWebhook === undefined) {
        return yield* Effect.die("A webhook that was just added isn't there.");
      }
      return connectionWebhook;
    });

    const find = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      webhookId: WebhookId,
    ) {
      const [foundWebhook] = yield* findWebhooks(
        and(eq(webhooks.organizationId, organizationId), eq(webhooks.id, webhookId)),
      );
      if (foundWebhook === undefined) {
        return yield* new WebhookNotFound({ message: "There is no such webhook." });
      }
      return foundWebhook;
    });

    /** The provider's setup when it is one of `wantedSetups`; otherwise says what to do instead. */
    const requireSetup = Effect.fnUntraced(function* (
      provider: { readonly providerId: ProviderId; readonly providerName: string },
      ...wantedSetups: ReadonlyArray<WebhookSetup>
    ) {
      const providerSetup = webhookSetupOf(provider.providerId);
      if (wantedSetups.includes(providerSetup)) return providerSetup;
      if (providerSetup === WebhookSetups.Automatic) {
        return yield* new WebhookSetupNotOffered({
          message: `sbx registers ${provider.providerName}'s webhook and picks its signing secret itself; add the webhook without one.`,
        });
      }
      if (providerSetup === WebhookSetups.Manual) {
        return yield* new WebhookSetupNotOffered({
          message: `${provider.providerName}'s webhook is registered by the operator: register the endpoint URL at ${provider.providerName}, then add the webhook with the signing secret it shows.`,
        });
      }
      return yield* new WebhookSetupNotOffered({
        message: `${provider.providerName} sends no webhooks; sbx reads its VMs instead.`,
      });
    });

    /** A transactional outbox: the status and the workflow's message, never one without the other. */
    const startOperation = Effect.fnUntraced(function* (
      webhookId: WebhookId,
      webhookAction: WebhookAction,
    ) {
      const operationId = newOperationId();
      const status = STATUS_DURING[webhookAction];
      yield* Effect.gen(function* () {
        const [storedWebhook] = yield* database
          .select()
          .from(webhooks)
          .where(eq(webhooks.id, webhookId))
          .for("update")
          .pipe(Effect.orDie);
        if (storedWebhook === undefined) {
          return yield* new WebhookNotFound({ message: "There is no such webhook." });
        }
        const now = yield* DateTime.now;
        if (isInFlight(storedWebhook.status) && !isStuck(storedWebhook.updatedAt, now)) {
          return yield* new WebhookBusy({
            webhookId,
            message: "sbx is still registering or removing this webhook; try again in a moment.",
          });
        }
        yield* database
          .update(webhooks)
          .set({ status, operationId, error: null })
          .where(eq(webhooks.id, webhookId))
          .pipe(Effect.orDie);
        yield* outbox.enqueue(WebhookOperationJob, {
          queue: `webhook:${webhookId}`,
          deduplicationKey: operationId,
          organizationId: storedWebhook.organizationId,
          payload: WebhookOperation.make({
            webhookId,
            operationId,
            action: webhookAction,
          }),
        });
      }).pipe(outbox.withTransaction);
    });

    const insertWebhook = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      addWebhook: AddWebhook,
      webhookSetup: WebhookSetup,
    ) {
      const webhookId = decodeWebhookId(newId("webhook"));
      // The operator's secret before the row, so a `registered` row always has one.
      let status: WebhookStatus = WebhookStatuses.NotRegistered;
      if (addWebhook.signingSecret !== undefined) {
        yield* secretStore
          .create(...signingSecretOf(organizationId, webhookId), addWebhook.signingSecret)
          .pipe(Effect.orDie);
        status = WebhookStatuses.Registered;
      }
      const insertedWebhooks = yield* database
        .insert(webhooks)
        .values({ id: webhookId, organizationId, connectionId: addWebhook.connectionId, status })
        .onConflictDoNothing({ target: webhooks.connectionId })
        .returning({ id: webhooks.id })
        .pipe(Effect.orDie);
      if (insertedWebhooks.length === 0) {
        // Another request added it first; its secret, not this one, is the webhook's.
        yield* secretStore.delete(...signingSecretOf(organizationId, webhookId)).pipe(Effect.orDie);
        return detailsOf(yield* findByConnection(addWebhook.connectionId));
      }
      if (webhookSetup === WebhookSetups.Automatic) {
        yield* startOperation(webhookId, WebhookActions.Register).pipe(Effect.orDie);
      }
      return detailsOf(yield* findByConnection(addWebhook.connectionId));
    });

    const add = Effect.fn("Webhook.add")(function* (
      organizationId: OrganizationId,
      addWebhook: AddWebhook,
    ) {
      const addedConnection = yield* connection.get(organizationId, addWebhook.connectionId);
      let wantedSetup: WebhookSetup = WebhookSetups.Automatic;
      if (addWebhook.signingSecret !== undefined) wantedSetup = WebhookSetups.Manual;
      const webhookSetup = yield* requireSetup(addedConnection, wantedSetup);
      const [existingWebhook] = yield* findWebhooks(
        eq(webhooks.connectionId, addWebhook.connectionId),
      );
      if (existingWebhook === undefined) {
        return yield* insertWebhook(organizationId, addWebhook, webhookSetup);
      }
      // Adding again never changes the secret. An automatic one whose
      // registration never started (storing the workflow's message failed after the insert) starts
      // it now; one that failed says why and is registered again on request.
      if (
        webhookSetup !== WebhookSetups.Automatic ||
        existingWebhook.status !== WebhookStatuses.NotRegistered ||
        existingWebhook.error !== null
      ) {
        return detailsOf(existingWebhook);
      }
      yield* startOperation(existingWebhook.id, WebhookActions.Register).pipe(
        Effect.catchTag("WebhookBusy", () => Effect.void),
        Effect.orDie,
      );
      return detailsOf(yield* find(organizationId, existingWebhook.id).pipe(Effect.orDie));
    });

    const endpointOf = Effect.fn("Webhook.endpointOf")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      const webhookConnection = yield* connection.get(organizationId, connectionId);
      yield* requireSetup(webhookConnection, WebhookSetups.Automatic, WebhookSetups.Manual);
      return { endpointUrl: endpointUrlOf(connectionId) };
    });

    const remove = Effect.fn("Webhook.remove")(function* (
      organizationId: OrganizationId,
      webhookId: WebhookId,
    ) {
      const foundWebhook = yield* find(organizationId, webhookId);
      // Asking again while it's being removed changes nothing; once stuck, it starts over.
      if (
        foundWebhook.status === WebhookStatuses.Removing &&
        !isStuck(foundWebhook.updatedAt, yield* DateTime.now)
      ) {
        return detailsOf(foundWebhook);
      }
      yield* startOperation(webhookId, WebhookActions.Remove);
      return detailsOf(yield* find(organizationId, webhookId));
    });

    /**
     * sbx can't ask the provider whether the secret is right; the next delivery tells. A refusal
     * recorded so far was checked against the old secret, so it is cleared.
     */
    const replaceSigningSecret = Effect.fn("Webhook.replaceSigningSecret")(function* (
      organizationId: OrganizationId,
      webhookId: WebhookId,
      signingSecret: Redacted.Redacted,
    ) {
      const foundWebhook = yield* find(organizationId, webhookId);
      yield* requireSetup(foundWebhook, WebhookSetups.Manual);
      if (foundWebhook.status !== WebhookStatuses.Registered) {
        return yield* new WebhookBusy({
          webhookId,
          message: "sbx is removing this webhook; add it again once it is gone.",
        });
      }
      yield* secretStore
        .put(...signingSecretOf(organizationId, webhookId), signingSecret)
        .pipe(Effect.orDie);
      yield* forgetSigningSecret(webhookId);
      yield* database
        .update(webhooks)
        .set({ lastRefusedAt: null, lastRefusal: null, lastRefusalCause: null })
        .where(eq(webhooks.id, webhookId))
        .pipe(Effect.orDie);
      return detailsOf(yield* find(organizationId, webhookId));
    });

    return { list, add, endpointOf, remove, replaceSigningSecret };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(WebhookReceiver.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(Outbox.layer),
  );
}
