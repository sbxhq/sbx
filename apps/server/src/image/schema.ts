import {
  type ConnectionId,
  ImageId,
  ImageStatus,
  ImageStatuses,
  type OperationId,
  type RepositoryId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";

import { connections } from "../connection/schema.ts";
import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { repositories } from "../repository/schema.ts";

/**
 * An image sbx builds on a connection's provider: the connection's base image (no repository), or
 * a repository's template on that connection. `status` and `operation_id` are the latest build's;
 * `reference` is the image sandboxes start from, the latest that built, which a rebuild that runs
 * or fails keeps.
 */
export const images = pgTable(
  "images",
  {
    id: prefixedId(ImageId, "image"),
    organizationId: organizationId(),
    connectionId: text("connection_id")
      .$type<ConnectionId>()
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .$type<RepositoryId>()
      .references(() => repositories.id, { onDelete: "cascade" }),
    status: text("status").$type<ImageStatus>().notNull(),
    operationId: text("operation_id").$type<OperationId>(),
    /** Whether the latest build is a template's refresh: the fetch, `mise install` and `prepare`. */
    refresh: boolean("refresh").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    error: text("error"),
    /** The last of what the latest build printed, so a person can follow it and see why it failed. */
    log: text("log").notNull().default(""),
    reference: text("reference"),
    builtAt: timestamp("built_at", { withTimezone: true }),
    /**
     * The fingerprint of what `reference` was built from: a template's recipe on the base image's
     * steps, or a base image's steps. A different one, or none (built before base images recorded
     * theirs), means out of date.
     */
    builtFingerprint: text("built_fingerprint"),
    /**
     * The default branch's commit when the build of `reference` began: the template has it or a
     * newer one. None for a base image, or when sbx couldn't read it from GitHub.
     */
    builtCommit: text("built_commit"),
    ...timestamps(),
  },
  (table) => [
    // One base image per connection: without it, rows with no repository would never clash.
    unique("images_one_per_connection_and_repository")
      .on(table.connectionId, table.repositoryId)
      .nullsNotDistinct(),
    check("images_status", isOneOf(table.status, ImageStatus.literals)),
    check(
      "images_built",
      sql`${table.status} <> ${sql.raw(`'${ImageStatuses.Built}'`)} or ${table.reference} is not null`,
    ),
  ],
);

export type StoredImage = typeof images.$inferSelect;
