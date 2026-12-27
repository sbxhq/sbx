import { OrganizationId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/** One organization's subscription is read from Polar at a time. */
export const billingQueueOf = (organizationId: OrganizationId) => `billing:${organizationId}`;

export const BillingSync = Schema.Struct({ organizationId: OrganizationId });

export const BillingSyncJob = OutboxJob("BillingSync", BillingSync);

/** Starts a personal organization's free trial at Polar; one per organization. */
export const BillingTrial = Schema.Struct({ organizationId: OrganizationId });

export const BillingTrialJob = OutboxJob("BillingTrial", BillingTrial);
