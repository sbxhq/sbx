import {
  ApplicationState,
  ExplainedApplicationState,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  EventId,
  type ConnectionId,
  SandboxEventType,
  SandboxState,
  SandboxStates,
  StartStep,
  type StateDetail,
  TransientSandboxState,
  type OperationId,
  type RepositoryId,
  SandboxId,
  type UserId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "../auth/schema.ts";
import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { connections } from "../connection/schema.ts";
import { repositories } from "../repository/schema.ts";

export const sandboxes = pgTable(
  "sandboxes",
  {
    id: prefixedId(SandboxId, "sandbox"),
    organizationId: organizationId(),
    /**
     * A repository with sandboxes can't be removed. None for a plain sandbox: an agent's, started
     * from the base image for a repository sbx doesn't know.
     */
    repositoryId: text("repository_id")
      .$type<RepositoryId>()
      .references(() => repositories.id),
    connectionId: text("connection_id")
      .$type<ConnectionId>()
      .notNull()
      .references(() => connections.id),
    /** What its checkout is on: the repository's default branch unless it was named; none without one. */
    branch: text("branch"),
    /** What a person called it, or what `unnamedSandboxNameOf` makes. */
    name: text("name").notNull(),
    /** Its `Host` in `~/.ssh/config`. Stored, since saved SSH environments hold on to it. */
    sshHost: text("ssh_host").notNull(),
    /** None for a pull request's sandbox: sbx started it, and it acts as the App. */
    createdByUserId: text("created_by_user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    /** The pull request it previews; its checkout follows the pull request's head. */
    pullRequestNumber: integer("pull_request_number"),
    /** The pull request's head commit as sbx last heard it, which its checkout moves to. */
    pullRequestHead: text("pull_request_head"),
    state: text("state").$type<SandboxState>().notNull(),
    stateDetail: jsonb("state_detail").$type<StateDetail>(),
    applicationState: text("application_state").$type<ApplicationState>(),
    applicationDetail: text("application_detail"),
    /** The step its last start reached, outside the machine's record; only a start shows it. */
    startStep: text("start_step").$type<StartStep>(),
    startStepAt: timestamp("start_step_at", { withTimezone: true }),
    /** How much of the VM's files the provider had copied in, in the machine step; none if it didn't say. */
    startCopiedPercent: integer("start_copied_percent"),
    operationId: text("operation_id").$type<OperationId>(),
    externalId: text("external_id"),
    revision: integer("revision").notNull(),
    /**
     * When it was last used: a preview request, a new SSH connection or typing in one, or starting
     * to run.
     */
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    /** Its TTL: how long it may go unused while running before sbx pauses it. */
    idleTimeoutMinutes: integer("idle_timeout_minutes")
      .notNull()
      .default(DEFAULT_IDLE_TIMEOUT_MINUTES),
    ...timestamps(),
  },
  (table) => [
    // An organization's list, which its open pages keep reading, and the counts its plan limits.
    index("sandboxes_organization_id_index").on(table.organizationId),
    uniqueIndex("sandboxes_organization_id_ssh_host_index").on(table.organizationId, table.sshHost),
    // A provider event without our label finds its sandbox by the VM's id on the connection.
    index("sandboxes_connection_id_external_id_index").on(table.connectionId, table.externalId),
    // One sandbox per pull request: events that arrive together create it once.
    uniqueIndex("sandboxes_one_per_pull_request").on(table.repositoryId, table.pullRequestNumber),
    // A deleting sandbox lets nobody in, so its creator may delete their account before it is gone.
    check(
      "sandboxes_created_by_someone_unless_a_pull_request",
      sql`${table.createdByUserId} is not null or ${table.pullRequestNumber} is not null or ${isOneOf(table.state, [SandboxStates.Deleting])}`,
    ),
    check(
      "sandboxes_branch_with_repository",
      sql`(${table.repositoryId} is null) = (${table.branch} is null)`,
    ),
    check(
      "sandboxes_pull_request_with_repository",
      sql`${table.repositoryId} is not null or ${table.pullRequestNumber} is null`,
    ),
    check("sandboxes_state", isOneOf(table.state, SandboxState.literals)),
    check(
      "sandboxes_idle_timeout_minutes",
      sql`${table.idleTimeoutMinutes} between 5 and ${sql.raw(String(24 * 60))}`,
    ),
    check(
      "sandboxes_application_state",
      isOneOf(table.applicationState, ApplicationState.literals),
    ),
    check("sandboxes_start_step", isOneOf(table.startStep, StartStep.literals)),
    check("sandboxes_start_copied_percent", sql`${table.startCopiedPercent} between 0 and 100`),
    check(
      "sandboxes_operation_only_in_transient_states",
      sql`(${table.operationId} is not null) = (${isOneOf(table.state, TransientSandboxState.literals)})`,
    ),
    check(
      "sandboxes_application_state_only_while_running",
      sql`(${table.applicationState} is not null) = (${table.state} = 'running')`,
    ),
    check(
      "sandboxes_application_detail_only_when_explained",
      sql`${table.applicationDetail} is null or ${isOneOf(table.applicationState, ExplainedApplicationState.literals)}`,
    ),
    check(
      "sandboxes_external_id_when_it_must_exist",
      sql`${table.externalId} is not null or ${table.state} not in ('running', 'paused', 'pausing', 'resuming', 'updating')`,
    ),
    check(
      "sandboxes_state_detail_only_when_failed_or_deleting",
      sql`(${table.stateDetail} is not null or ${table.state} <> 'failed') and (${table.stateDetail} is null or ${table.state} in ('failed', 'deleting'))`,
    ),
  ],
);

/** One `sandboxes` row as Drizzle reads it; `readRecord` turns it into a `SandboxRecord`. */
export type StoredSandbox = typeof sandboxes.$inferSelect;

export const sandboxEvents = pgTable(
  "sandbox_events",
  {
    id: prefixedId(EventId, "event"),
    organizationId: organizationId(),
    sandboxId: text("sandbox_id").$type<SandboxId>().notNull(),
    type: text("type").$type<SandboxEventType>().notNull(),
    fromState: text("from_state").$type<SandboxState>(),
    toState: text("to_state").$type<SandboxState>(),
    operationId: text("operation_id").$type<OperationId>(),
    revision: integer("revision").notNull(),
    actorUserId: text("actor_user_id").$type<UserId>(),
    /** Set when the change came from the provider: the id of the event it sent. */
    providerEventId: text("provider_event_id"),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("sandbox_events_type", isOneOf(table.type, SandboxEventType.literals)),
    index("sandbox_events_sandbox_id_created_at_index").on(table.sandboxId, table.createdAt),
    index("sandbox_events_organization_id_created_at_index").on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);
