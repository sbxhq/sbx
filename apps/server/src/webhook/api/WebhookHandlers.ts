import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Webhook } from "./Webhook.ts";
import { WebhookEvents } from "./WebhookEvents.ts";

export const WebhookHandlers = HttpApiBuilder.group(
  Api,
  "webhook",
  Effect.fn(function* (handlers) {
    const webhook = yield* Webhook;
    const webhookEvents = yield* WebhookEvents;
    return handlers.handleAll({
      listWebhooks: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* webhook.list(organizationId);
      }),
      addWebhook: Effect.fn(function* ({ payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* webhook.add(organizationId, payload);
      }),
      getWebhookEndpoint: Effect.fn(function* ({ query }) {
        const { organizationId } = yield* CurrentUser;
        return yield* webhook.endpointOf(organizationId, query.connectionId);
      }),
      replaceSigningSecret: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* webhook.replaceSigningSecret(
          organizationId,
          params.webhookId,
          payload.signingSecret,
        );
      }),
      removeWebhook: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* webhook.remove(organizationId, params.webhookId);
      }),
      // The body is read as it came: the provider signs its exact bytes.
      receiveWebhookEvent: Effect.fn(function* ({ params, request }) {
        const body = yield* request.text.pipe(Effect.orDie);
        return yield* webhookEvents.receiveEvent(params.connectionId, {
          headers: request.headers,
          body,
        });
      }),
    });
  }),
).pipe(Layer.provide(Webhook.layer), Layer.provide(WebhookEvents.layer));
