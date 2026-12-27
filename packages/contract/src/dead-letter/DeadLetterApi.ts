import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RequiredAction } from "../organization/roles.ts";
import { Authentication } from "../account/AccountApi.ts";
import { DeadLetterId, OperationId, ConnectionId, SandboxId, ServiceAccountId } from "../ids.ts";
import { ProviderId } from "../connection/fields.ts";
import { ServiceId } from "../service/fields.ts";
import { DeadLetterNotFound } from "./errors.ts";

/**
 * What a dead letter does when it is retried: destroy a VM at a provider, delete a resource at a
 * service, or run again a job that failed every retry.
 */
export const DeadLetterActions = {
  DestroyProviderSandbox: "destroy_provider_sandbox",
  DeleteServiceResource: "delete_service_resource",
  RunJob: "run_job",
} as const;

export const DeadLetterAction = Schema.Literals(Object.values(DeadLetterActions));
export type DeadLetterAction = typeof DeadLetterAction.Type;

/**
 * Where a parked call goes: a connection's provider, a service account's service, or sbx's own
 * queue of durable work (`kind` is the job's, `queue` what it is about, as `sandbox:<id>`).
 */
export const DeadLetterTarget = Schema.TaggedUnion({
  Connection: { connectionId: ConnectionId, providerId: ProviderId, name: Schema.String },
  ServiceAccount: { serviceAccountId: ServiceAccountId, serviceId: ServiceId, name: Schema.String },
  Job: { kind: Schema.String, queue: Schema.String, name: Schema.Literal("sbx") },
});
export type DeadLetterTarget = typeof DeadLetterTarget.Type;

/** A call parked after all its retries; `retrying` while a requested retry runs. */
export const DeadLetterDetails = Schema.Struct({
  id: DeadLetterId,
  target: DeadLetterTarget,
  /** None for a job that is about no sandbox. */
  sandboxId: Schema.NullOr(SandboxId),
  operationId: Schema.NullOr(OperationId),
  /**
   * What the call is about: the VM's id at the provider, the resource's name in the recipe, or
   * what the job was doing.
   */
  subject: Schema.String,
  action: DeadLetterAction,
  error: Schema.String,
  attempts: Schema.Int,
  retrying: Schema.Boolean,
  /** When a person asked for the retry that runs now; a retry can take minutes. */
  retryRequestedAt: Schema.NullOr(Schema.Date),
  createdAt: Schema.Date,
  lastAttemptAt: Schema.Date,
});
export type DeadLetterDetails = typeof DeadLetterDetails.Type;

const deadLetterParams = { deadLetterId: DeadLetterId };

export class DeadLetterApi extends HttpApiGroup.make("deadLetter")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(DeadLetterDetails) }),
    HttpApiEndpoint.post("retry", "/:deadLetterId/retry", {
      params: deadLetterParams,
      success: DeadLetterDetails,
      error: DeadLetterNotFound,
    }).annotate(RequiredAction, "manageDeadLetters"),
    HttpApiEndpoint.delete("dismiss", "/:deadLetterId", {
      params: deadLetterParams,
      error: DeadLetterNotFound,
    }).annotate(RequiredAction, "manageDeadLetters"),
  )
  .middleware(Authentication)
  .prefix("/api/dead-letters") {}
