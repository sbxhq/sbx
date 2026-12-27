import {
  type ConnectionId,
  WebhookEventNotVerified,
  type WebhookRefusalCause,
  WebhookRefusalCauses,
} from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Connection } from "../../connection/Connection.ts";
import { DeliveryChecks } from "../../connection/provider/ProviderClient.ts";
import { Database } from "../../database/Database.ts";
import { Sandbox } from "../../sandbox/api/Sandbox.ts";
import { webhooks } from "../schema.ts";
import { WebhookReceiver } from "../WebhookReceiver.ts";

/**
 * Receiving a provider's delivery: checking it against the
 * webhook's signing secret, and handing the event to the sandbox.
 */
export class WebhookEvents extends Context.Service<WebhookEvents>()(
  "@sbx/server/webhook/api/WebhookEvents",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const connection = yield* Connection;
      const sandbox = yield* Sandbox;
      const webhookReceiver = yield* WebhookReceiver;

      const receiveEvent = Effect.fn("WebhookEvents.receiveEvent")(function* (
        connectionId: ConnectionId,
        delivery: { readonly headers: Headers.Headers; readonly body: string },
      ) {
        const receivedAt = yield* DateTime.now;
        const refuse = (message: string) =>
          Effect.logWarning("Refused a webhook delivery", { connectionId, message }).pipe(
            Effect.andThen(Effect.fail(new WebhookEventNotVerified({ message }))),
          );
        const [receivingWebhook] = yield* database
          .select({
            id: webhooks.id,
            organizationId: webhooks.organizationId,
            connectionId: webhooks.connectionId,
          })
          .from(webhooks)
          .where(eq(webhooks.connectionId, connectionId))
          .pipe(Effect.orDie);
        if (receivingWebhook === undefined) {
          return yield* refuse("The connection has no webhook.");
        }
        const webhookId = receivingWebhook.id;
        // Otherwise a refused provider looks silent, and its operations wait minutes for events.
        const refuseForWebhook = (message: string, webhookRefusalCause: WebhookRefusalCause) =>
          database
            .update(webhooks)
            .set({
              lastRefusedAt: DateTime.toDateUtc(receivedAt),
              lastRefusal: message,
              lastRefusalCause: webhookRefusalCause,
            })
            .where(eq(webhooks.id, webhookId))
            .pipe(Effect.orDie, Effect.andThen(refuse(message)));
        const signingSecret = yield* webhookReceiver.cachedSigningSecret(webhookId);
        if (Option.isNone(signingSecret)) {
          return yield* refuseForWebhook(
            "sbx holds no signing secret for this webhook.",
            WebhookRefusalCauses.SigningSecret,
          );
        }
        const providerClient = yield* connection
          .clientFor(receivingWebhook.connectionId)
          .pipe(
            Effect.catch(({ message }) =>
              refuseForWebhook(message, WebhookRefusalCauses.Connection),
            ),
          );
        if (Option.isNone(providerClient.webhooks)) {
          return yield* refuseForWebhook(
            "This provider sends no webhooks.",
            WebhookRefusalCauses.Delivery,
          );
        }
        const providerSandboxEvent = yield* providerClient.webhooks.value
          .readEvent({
            ...delivery,
            receivedAt: DateTime.toEpochMillis(receivedAt),
            signingSecret: signingSecret.value,
          })
          .pipe(
            Effect.catch(({ failedDeliveryCheck, message }) => {
              let refusalCause: WebhookRefusalCause = WebhookRefusalCauses.Delivery;
              if (failedDeliveryCheck === DeliveryChecks.Signature) {
                refusalCause = WebhookRefusalCauses.SigningSecret;
              }
              return refuseForWebhook(message, refusalCause);
            }),
          );
        yield* database
          .update(webhooks)
          .set({ lastEventAt: DateTime.toDateUtc(receivedAt) })
          .where(eq(webhooks.id, webhookId))
          .pipe(Effect.orDie);
        if (Option.isNone(providerSandboxEvent)) return;
        yield* sandbox.receiveProviderEvent({
          organizationId: receivingWebhook.organizationId,
          connectionId,
          webhookId,
          providerSandboxEvent: providerSandboxEvent.value,
        });
      });

      return { receiveEvent };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Sandbox.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Database.layer),
    Layer.provide(WebhookReceiver.layer),
  );
}
