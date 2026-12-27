import { type DeadLetterId, JobId, type OrganizationId } from "@sbx/contract";
import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import type * as Schema from "effect/Schema";

import { prefixedId } from "../database/columns.ts";

/**
 * Work a transaction committed, for a Cloudflare Workflow to run. One job at a time runs per
 * `queue`, in `position` order: a job waits until every earlier one in its queue is completed.
 * Each claim counts an attempt (`attempts`, by `claimed_by`) and starts that attempt's Workflow
 * instance; `claim_expires_at` is the claim's lease until the instance starts the job, then when
 * the dispatcher next looks at the instance. `started_at` is when the attempt started,
 * `available_at` when a failed attempt may be claimed again, and `completed_at` when the job
 * finished or was parked as a dead letter, which lets the next job in the queue go.
 */
export const outbox = pgTable(
  "outbox",
  {
    id: prefixedId(JobId, "job"),
    position: bigint("position", { mode: "bigint" }).generatedAlwaysAsIdentity(),
    kind: text("kind").notNull(),
    queue: text("queue").notNull(),
    deduplicationKey: text("deduplication_key").notNull(),
    instanceId: text("instance_id").notNull(),
    /** The organization a job that keeps failing is parked for; none for GitHub's deliveries. */
    organizationId: text("organization_id").$type<OrganizationId>(),
    payload: jsonb("payload").$type<Schema.Json>().notNull(),
    /** The dead letter a job enqueued again by a person's retry answers to. */
    deadLetterId: text("dead_letter_id").$type<DeadLetterId>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    claimedBy: text("claimed_by"),
    claimExpiresAt: timestamp("claim_expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    unique("outbox_delivery").on(table.queue, table.kind, table.deduplicationKey),
    unique("outbox_instance").on(table.instanceId),
    index("outbox_pending")
      .on(table.queue, table.position)
      .where(sql`${table.completedAt} is null`),
    index("outbox_completed")
      .on(table.completedAt)
      .where(sql`${table.completedAt} is not null`),
  ],
);
