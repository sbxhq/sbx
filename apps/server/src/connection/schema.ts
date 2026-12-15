import { ConnectionId, KeyStatus, KeyStatuses, ProviderId } from "@sbx/contract";
import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, unique } from "drizzle-orm/pg-core";

import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";

/**
 * The providers sbx can run sandboxes on, one row each, shared by every organization. A migration
 * adds them (each needs its client in `connection/provider/`); `enabled` stops offering one.
 * `key_parts` labels what a person enters as the key, one input per part.
 */
export const providers = pgTable(
  "providers",
  {
    id: text("id").primaryKey().$type<ProviderId>(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    selfHostable: boolean("self_hostable").notNull().default(false),
    keyParts: text("key_parts")
      .array()
      .notNull()
      .default(sql`'{"API key"}'`),
    ...timestamps(),
  },
  (table) => [
    check("providers_id", isOneOf(table.id, ProviderId.literals)),
    check("providers_key_parts", sql`cardinality(${table.keyParts}) >= 1`),
  ],
);

/** An organization's connection to a provider; its API key is in the secret store, never here. */
export const connections = pgTable(
  "connections",
  {
    id: prefixedId(ConnectionId, "connection"),
    organizationId: organizationId(),
    providerId: text("provider_id")
      .$type<ProviderId>()
      .notNull()
      .references(() => providers.id),
    apiUrl: text("api_url"),
    keyStatus: text("key_status").$type<KeyStatus>().notNull().default(KeyStatuses.Unchecked),
    ...timestamps(),
  },
  (table) => [
    unique("connections_one_per_organization_and_provider").on(
      table.organizationId,
      table.providerId,
    ),
    check("connections_key_status", isOneOf(table.keyStatus, KeyStatus.literals)),
  ],
);

export type StoredConnection = typeof connections.$inferSelect;
