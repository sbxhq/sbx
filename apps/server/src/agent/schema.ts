import {
  AGENT_ACCOUNT_OWNERS,
  AgentAccountId,
  AgentAccountOwners,
  AgentLinkId,
  AgentSessionId,
  AgentVendorId,
  KeyStatus,
  KeyStatuses,
  type SandboxId,
  type UserId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";

import { users } from "../auth/schema.ts";
import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { sandboxes } from "../sandbox/schema.ts";

/** The vendors whose accounts are an organization's, with no member. */
const ORGANIZATION_VENDORS = AgentVendorId.literals.filter(
  (vendorId) => AGENT_ACCOUNT_OWNERS[vendorId] === AgentAccountOwners.Organization,
);

/**
 * An account at a coding agent's vendor, whose runner hands sbx work: a member's own (`user_id`), or,
 * for a vendor whose key is the whole organization's (`AGENT_ACCOUNT_OWNERS`), the organization's,
 * with no member. Its key is in the secret store, never here; `key_status` and `controller_problem`
 * are what the controllers container last reported of the controller that runs with it.
 */
export const agentAccounts = pgTable(
  "agent_accounts",
  {
    id: prefixedId(AgentAccountId, "agent_account"),
    organizationId: organizationId(),
    userId: text("user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "cascade" }),
    vendorId: text("vendor_id").$type<AgentVendorId>().notNull(),
    keyStatus: text("key_status").$type<KeyStatus>().notNull().default(KeyStatuses.Unchecked),
    controllerProblem: text("controller_problem"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    unique("agent_accounts_one_per_member_and_vendor").on(
      table.organizationId,
      table.userId,
      table.vendorId,
    ),
    uniqueIndex("agent_accounts_one_per_organization_and_vendor")
      .on(table.organizationId, table.vendorId)
      .where(sql`${table.userId} is null`),
    check("agent_accounts_vendor_id", isOneOf(table.vendorId, AgentVendorId.literals)),
    check(
      "agent_accounts_member_unless_the_organizations",
      sql`(${table.userId} is null) = (${isOneOf(table.vendorId, ORGANIZATION_VENDORS)})`,
    ),
    check("agent_accounts_key_status", isOneOf(table.keyStatus, KeyStatus.literals)),
  ],
);

/**
 * One of a vendor's sessions that an agent account's runner handed sbx, and the
 * sandbox it runs in. The sandbox is its account's member's, so deleting it in sbx takes the row
 * along, and the vendor's next spawn of the session gets a new one.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: prefixedId(AgentSessionId, "agent_session"),
    organizationId: organizationId(),
    /** None once the account is removed: the row stays, so its sandbox is still deleted in time. */
    agentAccountId: text("agent_account_id")
      .$type<AgentAccountId>()
      .references(() => agentAccounts.id, { onDelete: "set null" }),
    /** The vendor's id for the session, the same in every job about it. */
    vendorSessionId: text("vendor_session_id").notNull(),
    sandboxId: text("sandbox_id")
      .$type<SandboxId>()
      .notNull()
      .references(() => sandboxes.id, { onDelete: "cascade" }),
    ...timestamps(),
  },
  (table) => [
    unique("agent_sessions_one_per_vendor_session").on(table.agentAccountId, table.vendorSessionId),
    unique("agent_sessions_one_per_sandbox").on(table.sandboxId),
  ],
);

/**
 * Another email of a member's at a vendor whose sessions say who started them, linked from the
 * one-time link sbx emailed that address; the link itself is in Better Auth's verifications
 * (`AgentLink`). The email is stored in lower case.
 */
export const agentLinks = pgTable(
  "agent_links",
  {
    id: prefixedId(AgentLinkId, "agent_link"),
    organizationId: organizationId(),
    agentAccountId: text("agent_account_id")
      .$type<AgentAccountId>()
      .notNull()
      .references(() => agentAccounts.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    userId: text("user_id")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps(),
  },
  (table) => [
    unique("agent_links_one_per_account_and_email").on(table.agentAccountId, table.email),
    check("agent_links_email_lower_case", sql`${table.email} = lower(${table.email})`),
  ],
);
