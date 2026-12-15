import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { ConnectionId } from "../ids.ts";
import {
  BaseImageBuilding,
  ConnectionAlreadyAdded,
  ConnectionInUse,
  ConnectionKeyNotChecked,
  ConnectionKeyRejected,
  ConnectionNotFound,
  ProviderNotOffered,
} from "./errors.ts";
import { WebhookSetup } from "../webhook/fields.ts";
import { ImageStatus } from "../image/fields.ts";
import { ApiKey, KeyStatus } from "../key/fields.ts";
import { ProviderApiUrl, ProviderId } from "./fields.ts";

/** One label per part of a provider's key, in order; most have one (`["API key"]`). */
export const KeyParts = Schema.Array(Schema.String);
export type KeyParts = typeof KeyParts.Type;

/** A provider this server offers to organizations. */
export const ProviderDetails = Schema.Struct({
  id: ProviderId,
  name: Schema.String,
  selfHostable: Schema.Boolean,
  /** How its webhook is set up, so a connection to it can offer the right steps. */
  webhookSetup: WebhookSetup,
  keyParts: KeyParts,
});
export type ProviderDetails = typeof ProviderDetails.Type;

/** One of the organization's connections; its key is never sent back. */
export const ConnectionDetails = Schema.Struct({
  id: ConnectionId,
  providerId: ProviderId,
  providerName: Schema.String,
  keyParts: KeyParts,
  apiUrl: Schema.NullOr(ProviderApiUrl),
  keyStatus: KeyStatus,
  /** While the provider is known to be down: when sbx tries it again. */
  unavailableUntil: Schema.NullOr(Schema.Date),
  /** The latest base image build's status; none before the first. */
  baseImageStatus: Schema.NullOr(ImageStatus),
  /** Why the latest build failed. */
  baseImageError: Schema.NullOr(Schema.String),
  /** When the image sandboxes start from was built; none until one was. */
  baseImageBuiltAt: Schema.NullOr(Schema.Date),
  /** Whether the built base image comes from older steps than this server builds. */
  baseImageBehind: Schema.Boolean,
});
export type ConnectionDetails = typeof ConnectionDetails.Type;

/** The last part of what the connection's latest base image build printed. */
export const BaseImageLog = Schema.Struct({ log: Schema.String });

const Key = Schema.RedactedFromValue(ApiKey);

export const AddConnection = Schema.Struct({
  providerId: ProviderId,
  key: Key,
  apiUrl: Schema.NullOr(ProviderApiUrl),
});
export type AddConnection = typeof AddConnection.Type;

export const ReplaceConnectionKey = Schema.Struct({ key: Key });

const connectionParams = { connectionId: ConnectionId };

export class ConnectionApi extends HttpApiGroup.make("connection")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(ConnectionDetails) }),
    HttpApiEndpoint.get("providers", "/providers", {
      success: Schema.Array(ProviderDetails),
    }),
    HttpApiEndpoint.post("add", "/", {
      payload: AddConnection,
      success: ConnectionDetails,
      error: [ConnectionAlreadyAdded, ProviderNotOffered, ConnectionKeyRejected],
    }),
    HttpApiEndpoint.put("replaceKey", "/:connectionId/key", {
      params: connectionParams,
      payload: ReplaceConnectionKey,
      success: ConnectionDetails,
      error: [ConnectionNotFound, ConnectionKeyRejected],
    }),
    HttpApiEndpoint.post("checkKey", "/:connectionId/check", {
      params: connectionParams,
      success: ConnectionDetails,
      error: [ConnectionNotFound, ConnectionKeyNotChecked],
    }),
    HttpApiEndpoint.post("buildBaseImage", "/:connectionId/base-image", {
      params: connectionParams,
      success: ConnectionDetails,
      error: [ConnectionNotFound, BaseImageBuilding],
    }),
    HttpApiEndpoint.get("baseImageLog", "/:connectionId/base-image/log", {
      params: connectionParams,
      success: BaseImageLog,
      error: [ConnectionNotFound],
    }),
    HttpApiEndpoint.delete("remove", "/:connectionId", {
      params: connectionParams,
      error: [ConnectionNotFound, ConnectionInUse],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/connections") {}
