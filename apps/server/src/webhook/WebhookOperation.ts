import { ConnectionId, OperationId, OrganizationId, ProviderId, WebhookId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

export const WebhookActions = {
  Register: "register",
  Remove: "remove",
} as const;

export const WebhookAction = Schema.Literals(Object.values(WebhookActions));
export type WebhookAction = typeof WebhookAction.Type;

/** The operation id makes asking twice run once. */
export const WebhookOperation = Schema.Struct({
  webhookId: WebhookId,
  operationId: OperationId,
  action: WebhookAction,
});

/** What the workflow's steps need of the webhook, read once at its start and journaled. */
export const TargetWebhook = Schema.Struct({
  id: WebhookId,
  organizationId: OrganizationId,
  connectionId: ConnectionId,
  providerId: ProviderId,
  externalId: Schema.NullOr(Schema.String),
});
export type TargetWebhook = typeof TargetWebhook.Type;

export const WebhookOperationJob = OutboxJob("WebhookOperation", WebhookOperation);
