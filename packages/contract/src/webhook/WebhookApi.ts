import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RequiredAction } from "../organization/roles.ts";
import { Authentication } from "../account/AccountApi.ts";
import { ConnectionNotFound } from "../connection/errors.ts";
import { ConnectionId, WebhookId } from "../ids.ts";
import {
  WebhookBusy,
  WebhookEventNotVerified,
  WebhookNotFound,
  WebhookSetupNotOffered,
} from "./errors.ts";
import {
  WebhookRefusalCause,
  WebhookSetup,
  WebhookSigningSecret,
  WebhookStatus,
} from "./fields.ts";

/** Its signing secret is never sent back. `error` is why the last change failed. */
export const WebhookDetails = Schema.Struct({
  id: WebhookId,
  connectionId: ConnectionId,
  setup: WebhookSetup,
  status: WebhookStatus,
  endpointUrl: Schema.String,
  lastEventAt: Schema.NullOr(Schema.Date),
  lastRefusedAt: Schema.NullOr(Schema.Date),
  lastRefusal: Schema.NullOr(Schema.String),
  lastRefusalCause: Schema.NullOr(WebhookRefusalCause),
  error: Schema.NullOr(Schema.String),
});
export type WebhookDetails = typeof WebhookDetails.Type;

/**
 * `signingSecret` is the one the provider showed the operator (`manual`); left out where sbx
 * registers the webhook and picks its own (`automatic`).
 */
export const AddWebhook = Schema.Struct({
  connectionId: ConnectionId,
  signingSecret: Schema.optional(Schema.RedactedFromValue(WebhookSigningSecret)),
});
export type AddWebhook = typeof AddWebhook.Type;

export const ReplaceWebhookSigningSecret = Schema.Struct({
  signingSecret: Schema.RedactedFromValue(WebhookSigningSecret),
});

/** Where a connection's provider sends its events, known before its webhook is added. */
export const WebhookEndpoint = Schema.Struct({ endpointUrl: Schema.String });

const webhookParams = { webhookId: WebhookId };

// Registering and removing run as a workflow: the answer says `registering` or `removing`, and the
// webhook says how it ended.
export class WebhookApi extends HttpApiGroup.make("webhook")
  .add(
    HttpApiEndpoint.get("listWebhooks", "/", { success: Schema.Array(WebhookDetails) }),
    // The URL an operator registers at the provider before adding the webhook (`manual`).
    HttpApiEndpoint.get("getWebhookEndpoint", "/endpoint", {
      query: { connectionId: ConnectionId },
      success: WebhookEndpoint,
      error: [ConnectionNotFound, WebhookSetupNotOffered],
    }),
    // Adds the connection's webhook, or answers the one it has: with the operator's signing secret
    // it is registered at once (`manual`); otherwise sbx starts registering it (`automatic`).
    HttpApiEndpoint.post("addWebhook", "/", {
      payload: AddWebhook,
      success: WebhookDetails,
      error: [ConnectionNotFound, WebhookSetupNotOffered],
    }).annotate(RequiredAction, "manageConnections"),
    // Only where the operator registered it: sbx picks an automatic webhook's secret itself, so a
    // new one there means removing the webhook and adding it again.
    HttpApiEndpoint.put("replaceSigningSecret", "/:webhookId/signing-secret", {
      params: webhookParams,
      payload: ReplaceWebhookSigningSecret,
      success: WebhookDetails,
      error: [WebhookNotFound, WebhookSetupNotOffered, WebhookBusy],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.delete("removeWebhook", "/:webhookId", {
      params: webhookParams,
      success: WebhookDetails,
      error: [WebhookNotFound, WebhookBusy],
    }).annotate(RequiredAction, "manageConnections"),
  )
  .middleware(Authentication)
  // After the middleware, so no session: the provider's signature over the raw body authenticates
  // it, so it has no payload schema. 500 when not stored, so the provider sends it again.
  .add(
    HttpApiEndpoint.post("receiveWebhookEvent", "/connections/:connectionId/events", {
      params: { connectionId: ConnectionId },
      error: WebhookEventNotVerified,
    }),
  )
  .prefix("/api/webhooks") {}
