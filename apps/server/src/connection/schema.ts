import {
  type AccountSettingDefinition,
  type AccountSettings,
  ConnectionId,
  KeyStatus,
  KeyStatuses,
  ProviderId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";

import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";

/**
 * The providers sbx can run sandboxes on, one row each, shared by every organization. A migration
 * adds them (each needs its client in `connection/provider/`); `enabled` stops offering one.
 * `key_parts` labels what a person enters as the key, one input per part, `connection_settings`
 * what else a connection needs.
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
    /** Where the provider's dashboard makes a key, linked from the form that takes one. */
    keyGuideUrl: text("key_guide_url"),
    connectionSettings: jsonb("connection_settings")
      .$type<ReadonlyArray<AccountSettingDefinition>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...timestamps(),
  },
  (table) => [
    check("providers_id", isOneOf(table.id, ProviderId.literals)),
    check("providers_key_parts", sql`cardinality(${table.keyParts}) >= 1`),
    check(
      "providers_connection_settings",
      sql`jsonb_typeof(${table.connectionSettings}) = 'array'`,
    ),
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
    settings: jsonb("settings")
      .$type<AccountSettings>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    keyStatus: text("key_status").$type<KeyStatus>().notNull().default(KeyStatuses.Unchecked),
    /** The key's last four characters, to tell keys apart; none for a short key. */
    keyEnding: text("key_ending"),
    /** Picked for sandboxes without a repository; with none picked, the first connected is. */
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("connections_one_default_per_organization")
      .on(table.organizationId)
      .where(sql`${table.isDefault}`),
    unique("connections_one_per_organization_and_provider").on(
      table.organizationId,
      table.providerId,
    ),
    check("connections_key_status", isOneOf(table.keyStatus, KeyStatus.literals)),
    check("connections_settings", sql`jsonb_typeof(${table.settings}) = 'object'`),
  ],
);

export type StoredConnection = typeof connections.$inferSelect;
