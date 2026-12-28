import { OrganizationDeletionId } from "@sbx/contract";
import { pgTable } from "drizzle-orm/pg-core";

import { organizationId, prefixedId, timestamps } from "../database/columns.ts";

/**
 * An organization being deleted with the account of its last member: its sandboxes are deleting,
 * and `OrganizationDeletion` removes the rest once they are gone. The row goes with the
 * organization, in the same transaction.
 */
export const organizationDeletions = pgTable("organization_deletions", {
  id: prefixedId(OrganizationDeletionId, "organization_deletion"),
  organizationId: organizationId().unique(),
  ...timestamps(),
});
