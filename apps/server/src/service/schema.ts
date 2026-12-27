import {
  KeyStatus,
  KeyStatuses,
  type OperationId,
  type SandboxId,
  ServiceAccountId,
  ServiceResourceId,
  ServiceResourceStatus,
  ServiceResourceStatuses,
  type AccountSettingDefinition,
  type AccountSettings,
  ServiceId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { sandboxes } from "../sandbox/schema.ts";
import type { ServiceLocation, StoredServiceOptions } from "./client/ServiceClient.ts";

/**
 * The services where sbx can make resources, one row each, shared by every organization. A migration adds
 * them (each needs its client in `service/client/`); `enabled` stops offering one. `key_parts`
 * labels what a person enters as the key, `account_settings` what else an account needs.
 */
export const services = pgTable(
  "services",
  {
    id: text("id").primaryKey().$type<ServiceId>(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    keyParts: text("key_parts")
      .array()
      .notNull()
      .default(sql`'{"API key"}'`),
    keyGuideUrl: text("key_guide_url"),
    accountSettings: jsonb("account_settings")
      .$type<ReadonlyArray<AccountSettingDefinition>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...timestamps(),
  },
  (table) => [
    check("services_id", isOneOf(table.id, ServiceId.literals)),
    check("services_key_parts", sql`cardinality(${table.keyParts}) >= 1`),
    check("services_account_settings", sql`jsonb_typeof(${table.accountSettings}) = 'array'`),
  ],
);

/** An organization's account at a service; its API key is in the secret store, never here. */
export const serviceAccounts = pgTable(
  "service_accounts",
  {
    id: prefixedId(ServiceAccountId, "service_account"),
    organizationId: organizationId(),
    serviceId: text("service_id")
      .$type<ServiceId>()
      .notNull()
      .references(() => services.id),
    settings: jsonb("settings").$type<AccountSettings>().notNull(),
    baseUrl: text("base_url"),
    keyStatus: text("key_status").$type<KeyStatus>().notNull().default(KeyStatuses.Unchecked),
    /** The key's last four characters, to tell keys apart; none for a short key. */
    keyEnding: text("key_ending"),
    ...timestamps(),
  },
  (table) => [
    unique("service_accounts_one_per_organization_and_service").on(
      table.organizationId,
      table.serviceId,
    ),
    check("service_accounts_key_status", isOneOf(table.keyStatus, KeyStatus.literals)),
    check("service_accounts_settings", sql`jsonb_typeof(${table.settings}) = 'object'`),
  ],
);

export type StoredServiceAccount = typeof serviceAccounts.$inferSelect;

const statusIn = (...statuses: ReadonlyArray<string>) =>
  sql.raw(`status in (${statuses.map((status) => `'${status}'`).join(", ")})`);

/**
 * The resource a service made for one sandbox, recorded before the service is called. Its secret
 * outputs are in the secret store, named after its id; `outputs` holds the rest. `operation_id` is
 * the `ServiceResourceOperation` that owns it now: an outcome is recorded only by that one. A row
 * is one member of `ServiceResourceRecord`, which the checks keep it to.
 */
export const serviceResources = pgTable(
  "service_resources",
  {
    id: prefixedId(ServiceResourceId, "service_resource"),
    organizationId: organizationId(),
    /** A sandbox with resources can't go, so no resource is left with nothing pointing at it. */
    sandboxId: text("sandbox_id")
      .$type<SandboxId>()
      .notNull()
      .references(() => sandboxes.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    serviceAccountId: text("service_account_id")
      .$type<ServiceAccountId>()
      .notNull()
      .references(() => serviceAccounts.id, { onDelete: "restrict" }),
    serviceId: text("service_id")
      .$type<ServiceId>()
      .notNull()
      .references(() => services.id),
    /** The recipe's options when the resource was made; changing them later changes nothing here. */
    options: jsonb("options").$type<StoredServiceOptions>().notNull(),
    status: text("status").$type<ServiceResourceStatus>().notNull(),
    location: jsonb("location").$type<ServiceLocation>(),
    outputs: jsonb("outputs").$type<Readonly<Record<string, string>>>(),
    error: text("error"),
    operationId: text("operation_id").$type<OperationId>(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("service_resources_one_attached_per_name")
      .on(table.sandboxId, table.name)
      .where(
        sql.raw(
          `status not in ('${ServiceResourceStatuses.Detached}', '${ServiceResourceStatuses.Deleting}')`,
        ),
      ),
    index("service_resources_service_account_id_index").on(table.serviceAccountId),
    check("service_resources_status", isOneOf(table.status, ServiceResourceStatus.literals)),
    check(
      "service_resources_ready_is_made",
      sql`not ${statusIn(ServiceResourceStatuses.Ready)} or (${table.location} is not null and ${table.outputs} is not null)`,
    ),
    check(
      "service_resources_detached_is_located",
      sql`not ${statusIn(ServiceResourceStatuses.Detached)} or ${table.location} is not null`,
    ),
    check(
      "service_resources_failed_has_error",
      sql`not ${statusIn(ServiceResourceStatuses.Failed)} or ${table.error} is not null`,
    ),
    check(
      "service_resources_outputs_once_made",
      sql`${table.outputs} is null or ${statusIn(
        ServiceResourceStatuses.Ready,
        ServiceResourceStatuses.Detached,
        ServiceResourceStatuses.Deleting,
      )}`,
    ),
  ],
);

export type StoredServiceResource = typeof serviceResources.$inferSelect;
