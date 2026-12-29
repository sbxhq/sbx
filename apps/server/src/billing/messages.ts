import { OrganizationId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/** One organization's subscription is read from Polar at a time. */
export const billingQueueOf = (organizationId: OrganizationId) => `billing:${organizationId}`;

export const BillingSync = Schema.Struct({ organizationId: OrganizationId });

export const BillingSyncJob = OutboxJob("BillingSync", BillingSync);

/**
 * Closes what an organization on Free no longer has. A queue of its own, so one that waits for a
 * sandbox to finish starting never holds up the sync of a new subscription.
 */
export const planCleanupQueueOf = (organizationId: OrganizationId) =>
  `plan-cleanup:${organizationId}`;

export const PlanCleanup = Schema.Struct({ organizationId: OrganizationId });

export const PlanCleanupJob = OutboxJob("PlanCleanup", PlanCleanup);

/** Starts a personal organization's free trial at Polar; one per organization. */
export const BillingTrial = Schema.Struct({ organizationId: OrganizationId });

export const BillingTrialJob = OutboxJob("BillingTrial", BillingTrial);

/** Where a new personal organization's trial job is stored, and found again while it runs. */
export const newTrialJobOf = (organizationId: OrganizationId) => ({
  queue: billingQueueOf(organizationId),
  deduplicationKey: `trial:${organizationId}`,
});
