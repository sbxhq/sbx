import {
  DeadLetterId,
  OperationId,
  OrganizationId,
  SandboxId,
  ServiceAccountId,
  ServiceAccountSettings,
  ServiceId,
  ServiceResourceId,
} from "@sbx/contract";
import * as Schema from "effect/Schema";

import { ServiceLocation } from "./client/ServiceClient.ts";
import { OutboxJob } from "../outbox/OutboxJob.ts";

export const ServiceResourceActions = { Make: "make", Delete: "delete" } as const;

export const ServiceResourceAction = Schema.Literals(Object.values(ServiceResourceActions));
export type ServiceResourceAction = typeof ServiceResourceAction.Type;

/**
 * What an operation acts on: a resource's row, or a resource whose delete was parked as a dead letter
 * (its row is gone; the dead letter holds its account and location).
 */
export const ServiceResourceTarget = Schema.Union([
  Schema.TaggedStruct("Resource", {
    serviceResourceId: ServiceResourceId,
    action: ServiceResourceAction,
  }),
  Schema.TaggedStruct("ParkedResource", {
    deadLetterId: DeadLetterId,
    serviceAccountId: ServiceAccountId,
    location: ServiceLocation,
  }),
]);

/**
 * Makes or deletes one service resource, or retries a parked resource's delete; the operation id makes
 * asking twice run once, and is the resource's `operation_id` while it owns it. The sandbox
 * operation starts one per resource to make at the same time as its VM, and awaits them before the
 * app's own commands.
 */
export const ServiceResourceOperation = Schema.Struct({
  operationId: OperationId,
  target: ServiceResourceTarget,
});

export const ResourceAccount = Schema.Struct({
  serviceAccountId: ServiceAccountId,
  serviceId: ServiceId,
});
export type ResourceAccount = typeof ResourceAccount.Type;

/** What the steps need of the resource, read once at the operation's start and journaled. */
export const TargetResource = Schema.Struct({
  id: ServiceResourceId,
  organizationId: OrganizationId,
  sandboxId: SandboxId,
  name: Schema.String,
  serviceAccountId: ServiceAccountId,
  serviceId: ServiceId,
  options: Schema.Record(Schema.String, Schema.Unknown),
  location: Schema.NullOr(ServiceLocation),
  /** The account's settings; `find` needs them when no location was recorded. */
  settings: ServiceAccountSettings,
});
export type TargetResource = typeof TargetResource.Type;

export const ServiceResourceOperationJob = OutboxJob(
  "ServiceResourceOperation",
  ServiceResourceOperation,
);
