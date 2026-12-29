import * as Schema from "effect/Schema";

import { ServiceAccountId } from "../ids.ts";
import { ServiceId } from "./fields.ts";

export class ServiceAccountNotFound extends Schema.TaggedError<ServiceAccountNotFound>()(
  "ServiceAccountNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** An organization has one account per service. */
export class ServiceAccountAlreadyAdded extends Schema.TaggedError<ServiceAccountAlreadyAdded>()(
  "ServiceAccountAlreadyAdded",
  { serviceId: ServiceId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The service is turned off, or this server doesn't offer it. */
export class ServiceNotOffered extends Schema.TaggedError<ServiceNotOffered>()(
  "ServiceNotOffered",
  { serviceId: ServiceId, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** A setting is missing, unknown, or refused by the service; `setting` names it. */
export class ServiceAccountSettingInvalid extends Schema.TaggedError<ServiceAccountSettingInvalid>()(
  "ServiceAccountSettingInvalid",
  { serviceId: ServiceId, setting: Schema.String, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** The service refused the key, so sbx didn't save it. */
export class ServiceAccountKeyRejected extends Schema.TaggedError<ServiceAccountKeyRejected>()(
  "ServiceAccountKeyRejected",
  { serviceId: ServiceId, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** The service couldn't be asked; try again later. */
export class ServiceNotReached extends Schema.TaggedError<ServiceNotReached>()(
  "ServiceNotReached",
  { serviceId: ServiceId, message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** An account with resources at its service, or parked deletes of them, can't be removed. */
export class ServiceAccountInUse extends Schema.TaggedError<ServiceAccountInUse>()(
  "ServiceAccountInUse",
  { serviceAccountId: ServiceAccountId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The recipe names services the organization has no account for, so its app couldn't start. */
export class ServicesNotConnected extends Schema.TaggedError<ServicesNotConnected>()(
  "ServicesNotConnected",
  { serviceIds: Schema.Array(ServiceId), message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class ServiceResourceNotFound extends Schema.TaggedError<ServiceResourceNotFound>()(
  "ServiceResourceNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The resource is being made or deleted, or the recipe no longer names it (to reset). */
export class ServiceResourceBusy extends Schema.TaggedError<ServiceResourceBusy>()(
  "ServiceResourceBusy",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}
