import type { ConnectionId, OperationId } from "@sbx/contract";
import { WebhookId, WebhookRefusalCause, WebhookStatus, WebhookStatuses } from "@sbx/contract";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { connections } from "../connection/schema.ts";
import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";

/**
 * A connection with a webhook can't be removed (the foreign key refuses it), so its webhook goes
 * first. Its signing secret is in the secret store, named after the webhook's id.
 */
export const webhooks = pgTable(
  "webhooks",
  {
    id: prefixedId(WebhookId, "webhook"),
    organizationId: organizationId(),
    connectionId: text("connection_id")
      .$type<ConnectionId>()
      .notNull()
      .unique()
      .references(() => connections.id),
    status: text("status").$type<WebhookStatus>().notNull().default(WebhookStatuses.NotRegistered),
    /** The registering or removing that runs now; a workflow for another one stops. */
    operationId: text("operation_id").$type<OperationId>(),
    externalId: text("external_id"),
    /** Why the last change failed; cleared when one succeeds. */
    error: text("error"),
    /** When the last event the signature checked out for arrived. */
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    /** Anyone can post to the endpoint: a refusal says what arrived, not that the provider sent it. */
    lastRefusedAt: timestamp("last_refused_at", { withTimezone: true }),
    lastRefusal: text("last_refusal"),
    lastRefusalCause: text("last_refusal_cause").$type<WebhookRefusalCause>(),
    ...timestamps(),
  },
  (table) => [
    check("webhooks_status", isOneOf(table.status, WebhookStatus.literals)),
    check(
      "webhooks_last_refusal_cause",
      isOneOf(table.lastRefusalCause, WebhookRefusalCause.literals),
    ),
  ],
);

export type StoredWebhook = typeof webhooks.$inferSelect;
