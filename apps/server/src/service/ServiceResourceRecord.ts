import {
  OperationId,
  OrganizationId,
  SandboxId,
  ServiceAccountId,
  ServiceId,
  ServiceResourceId,
  ServiceResourceStatuses,
} from "@sbx/contract";
import * as Schema from "effect/Schema";

import { ServiceLocation } from "./client/ServiceClient.ts";

const Outputs = Schema.Record(Schema.String, Schema.String);

const fields = {
  id: ServiceResourceId,
  organizationId: OrganizationId,
  sandboxId: SandboxId,
  name: Schema.String,
  serviceAccountId: ServiceAccountId,
  serviceId: ServiceId,
  options: Schema.Record(Schema.String, Schema.Unknown),
  operationId: Schema.NullOr(OperationId),
  createdAt: Schema.Date,
};

/** Recorded, being made; a location once the service started it. */
export const Creating = Schema.Struct({
  status: Schema.Literal(ServiceResourceStatuses.Creating),
  ...fields,
  location: Schema.NullOr(ServiceLocation),
  outputs: Schema.Null,
  error: Schema.Null,
});

/** Made; its outputs reach the app. */
export const Ready = Schema.Struct({
  status: Schema.Literal(ServiceResourceStatuses.Ready),
  ...fields,
  location: ServiceLocation,
  outputs: Outputs,
  error: Schema.Null,
});

/** The service refused it; a restart tries again. */
export const Failed = Schema.Struct({
  status: Schema.Literal(ServiceResourceStatuses.Failed),
  ...fields,
  location: Schema.NullOr(ServiceLocation),
  outputs: Schema.Null,
  error: Schema.String,
});

/** The recipe no longer names it: kept, not in the app's env. */
export const Detached = Schema.Struct({
  status: Schema.Literal(ServiceResourceStatuses.Detached),
  ...fields,
  location: ServiceLocation,
  outputs: Schema.NullOr(Outputs),
  error: Schema.NullOr(Schema.String),
});

/** A person or the sandbox's delete asked for it to go. */
export const Deleting = Schema.Struct({
  status: Schema.Literal(ServiceResourceStatuses.Deleting),
  ...fields,
  location: Schema.NullOr(ServiceLocation),
  outputs: Schema.NullOr(Outputs),
  error: Schema.NullOr(Schema.String),
});

/**
 * A service resource, one member per status, decoded from its row: what a status has is in its
 * member, so code that reads a ready resource's outputs can't get none.
 */
export const ServiceResourceRecord = Schema.Union([Creating, Ready, Failed, Detached, Deleting]);
export type ServiceResourceRecord = typeof ServiceResourceRecord.Type;
