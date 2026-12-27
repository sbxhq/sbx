import * as Schema from "effect/Schema";

import { ConnectionId } from "../ids.ts";
import { ProviderId } from "./fields.ts";

/** The organization has no connection it could use for this. */
export class NoConnection extends Schema.TaggedError<NoConnection>()(
  "NoConnection",
  { providerId: Schema.NullOr(ProviderId), message: Schema.String },
  { httpApiStatus: 422 },
) {}

export class ConnectionNotFound extends Schema.TaggedError<ConnectionNotFound>()(
  "ConnectionNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** An organization has one connection per provider. */
export class ConnectionAlreadyAdded extends Schema.TaggedError<ConnectionAlreadyAdded>()(
  "ConnectionAlreadyAdded",
  { providerId: ProviderId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The provider is turned off, or this server doesn't offer it. */
export class ProviderNotOffered extends Schema.TaggedError<ProviderNotOffered>()(
  "ProviderNotOffered",
  { providerId: ProviderId, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** A connection with sandboxes on it can't be removed. */
export class ConnectionInUse extends Schema.TaggedError<ConnectionInUse>()(
  "ConnectionInUse",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A setting is missing, unknown, or refused by the provider; `setting` names it. */
export class ConnectionSettingInvalid extends Schema.TaggedError<ConnectionSettingInvalid>()(
  "ConnectionSettingInvalid",
  { providerId: ProviderId, setting: Schema.String, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** The provider refused the key, so sbx didn't save it. */
export class ConnectionKeyRejected extends Schema.TaggedError<ConnectionKeyRejected>()(
  "ConnectionKeyRejected",
  { providerId: ProviderId, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** A key being tested couldn't be checked: the provider didn't answer. */
export class ProviderNotReached extends Schema.TaggedError<ProviderNotReached>()(
  "ProviderNotReached",
  { providerId: ProviderId, message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** The provider couldn't be asked whether it accepts the key; try again later. */
export class ConnectionKeyNotChecked extends Schema.TaggedError<ConnectionKeyNotChecked>()(
  "ConnectionKeyNotChecked",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** The connection's provider is known to be down right now; sbx tries it again later. */
export class ConnectionUnavailable extends Schema.TaggedError<ConnectionUnavailable>()(
  "ConnectionUnavailable",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** The connection has no built base image yet, so no sandbox can start on it. */
export class BaseImageNotBuilt extends Schema.TaggedError<BaseImageNotBuilt>()(
  "BaseImageNotBuilt",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The connection's base image is being built already. */
export class BaseImageBuilding extends Schema.TaggedError<BaseImageBuilding>()(
  "BaseImageBuilding",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 409 },
) {}
