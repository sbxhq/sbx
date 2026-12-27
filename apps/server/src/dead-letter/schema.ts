import {
  DeadLetterAction,
  DeadLetterActions,
  DeadLetterId,
  type JobId,
  type OperationId,
  type ConnectionId,
  type SandboxId,
  type ServiceAccountId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";

import { organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { connections } from "../connection/schema.ts";
import type { StoredJob } from "../outbox/Outbox.ts";
import type { ServiceLocation } from "../service/client/ServiceClient.ts";
import { serviceAccounts } from "../service/schema.ts";

/**
 * `sandbox_id` is plain text, not a foreign key: a dead letter outlives its sandbox's row. One per
 * operation and action, or per job, so a replayed step writing it again changes nothing. Its target
 * is a connection (a VM to destroy, by its external id), a service account (a resource to delete,
 * by its recorded location and its name in the recipe) or the outbox (`job`, the job as it was
 * stored, to enqueue again); a check pairs each action with its target.
 */
export const deadLetters = pgTable(
  "dead_letters",
  {
    id: prefixedId(DeadLetterId, "dead_letter"),
    organizationId: organizationId(),
    connectionId: text("connection_id")
      .$type<ConnectionId>()
      .references(() => connections.id),
    serviceAccountId: text("service_account_id")
      .$type<ServiceAccountId>()
      .references(() => serviceAccounts.id),
    sandboxId: text("sandbox_id").$type<SandboxId>(),
    operationId: text("operation_id").$type<OperationId>(),
    jobId: text("job_id").$type<JobId>(),
    job: jsonb("job").$type<StoredJob>(),
    externalId: text("external_id"),
    location: jsonb("location").$type<ServiceLocation>(),
    resourceName: text("resource_name"),
    action: text("action").$type<DeadLetterAction>().notNull(),
    error: text("error").notNull(),
    attempts: integer("attempts").notNull().default(1),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set while a retry a person asked for runs. */
    retryRequestedAt: timestamp("retry_requested_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    unique("dead_letters_one_per_operation_and_action").on(table.operationId, table.action),
    unique("dead_letters_one_per_job").on(table.jobId),
    check(
      "dead_letters_action",
      sql.raw(
        `"action" in (${DeadLetterAction.literals.map((action) => `'${action}'`).join(", ")})`,
      ),
    ),
    check(
      "dead_letters_target",
      sql.raw(
        `("action" = '${DeadLetterActions.DestroyProviderSandbox}' and "connection_id" is not null and "service_account_id" is null and "external_id" is not null and "sandbox_id" is not null and "operation_id" is not null)` +
          ` or ("action" = '${DeadLetterActions.DeleteServiceResource}' and "service_account_id" is not null and "connection_id" is null and "location" is not null and "resource_name" is not null and "sandbox_id" is not null and "operation_id" is not null)` +
          ` or ("action" = '${DeadLetterActions.RunJob}' and "job_id" is not null and "job" is not null and "connection_id" is null and "service_account_id" is null)`,
      ),
    ),
  ],
);

export type StoredDeadLetter = typeof deadLetters.$inferSelect;
