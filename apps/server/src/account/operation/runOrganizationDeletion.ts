import * as Effect from "effect/Effect";

import type { OrganizationDeletion } from "../OrganizationDeletion.ts";
import { OrganizationDeletionSteps } from "./OrganizationDeletionSteps.ts";

/**
 * One pass. While a member is left it changes nothing, and drops the deletion once that member
 * has stayed too long. While a sandbox, a parked cleanup or a webhook is still going, it asks them
 * along, deletes the customer at the payment provider and stops; the next minute's pass looks
 * again. Then the rest goes in the order removing it by hand takes: repositories, service accounts,
 * connections, agent accounts, the customer at the payment provider, the secrets' folder and the
 * organization.
 */
export const runOrganizationDeletion = Effect.fn("OrganizationDeletion")(function* ({
  organizationId,
}: typeof OrganizationDeletion.Type) {
  const steps = yield* OrganizationDeletionSteps;
  const deletionState = yield* steps.readState(organizationId);
  if (deletionState === "gone") return;
  if (deletionState === "abandoned") {
    yield* steps.cancel(organizationId);
    return yield* Effect.logWarning("An organization's deletion was dropped: its member stayed", {
      organizationId,
    });
  }
  // Someone still in it (a request cut off before the person went, or a member who just joined)
  // keeps everything as it is.
  if (deletionState === "waitingForMembers") {
    return yield* Effect.logInfo("An organization being deleted waits for its members to go", {
      organizationId,
    });
  }
  const waitingFor = yield* steps.startDeletes(organizationId);
  if (waitingFor.sandboxes > 0 || waitingFor.deadLetters > 0 || waitingFor.webhooks > 0) {
    // A cleanup can wait for an operator; the person's address and plan at the payment provider
    // don't wait with it, so they can sign up again.
    yield* steps.forgetCustomer(organizationId);
    return yield* Effect.logInfo("An organization being deleted waits for its cleanups", {
      organizationId,
      ...waitingFor,
    });
  }
  yield* steps.removeRepositories(organizationId);
  yield* steps.removeServiceAccounts(organizationId);
  yield* steps.removeConnections(organizationId);
  yield* steps.removeAgentAccounts(organizationId);
  yield* steps.forgetCustomer(organizationId);
  yield* steps.deleteSecretFolder(organizationId);
  yield* steps.deleteOrganization(organizationId);
});
