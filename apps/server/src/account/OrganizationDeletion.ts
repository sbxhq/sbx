import { OrganizationId } from "@sbx/contract";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/** One pass at a time per organization. */
export const organizationDeletionQueueOf = (organizationId: OrganizationId) =>
  `organization-deletion:${organizationId}`;

/**
 * One pass over an organization being deleted: it deletes what nothing else waits on and stops
 * at what is still going (sandboxes deleting, webhooks being removed); the next pass, a minute
 * later, goes on from there.
 */
export const OrganizationDeletion = Schema.Struct({ organizationId: OrganizationId });

export const OrganizationDeletionJob = OutboxJob("OrganizationDeletion", OrganizationDeletion);

/** What a pass found still going, so the organization can't go yet; nothing once it is gone. */
export const OrganizationDeletionWait = Schema.Struct({
  sandboxes: Schema.Int,
  deadLetters: Schema.Int,
  webhooks: Schema.Int,
});

/**
 * Where a deletion stands when a pass starts. Its organization goes only once nobody is a member:
 * a request that failed before the person was deleted leaves them in it, and if they don't finish
 * within `ABANDONED_AFTER` the deletion is dropped, so they keep a working organization.
 */
export const OrganizationDeletionState = Schema.Literals([
  "gone",
  "waitingForMembers",
  "abandoned",
  "ready",
]);

/** Twice the deletion link's lifetime: by then the person won't finish with that link. */
export const ABANDONED_AFTER = Duration.hours(2);
