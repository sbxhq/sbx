import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RequiredAction } from "../organization/roles.ts";
import { Authentication } from "../account/AccountApi.ts";
import { ConnectionId } from "../ids.ts";
import {
  BaseImageBuilding,
  ConnectionAlreadyAdded,
  ConnectionInUse,
  ConnectionKeyNotChecked,
  ConnectionKeyRejected,
  ConnectionNotFound,
  ConnectionSettingInvalid,
  ProviderNotOffered,
  ProviderNotReached,
} from "./errors.ts";
import { WebhookSetup } from "../webhook/fields.ts";
import { ImageStatus } from "../image/fields.ts";
import {
  AccountSettingDefinition,
  AccountSettings,
  ApiKey,
  KeyStatus,
  SettingChoice,
} from "../key/fields.ts";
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
  /** Where its dashboard makes a key; none when sbx doesn't know. */
  keyGuideUrl: Schema.NullOr(Schema.String),
  /** What a connection needs besides its key (the team a token runs sandboxes in). */
  connectionSettings: Schema.Array(AccountSettingDefinition),
});
export type ProviderDetails = typeof ProviderDetails.Type;

/** One of the organization's connections; its key is never sent back. */
export const ConnectionDetails = Schema.Struct({
  id: ConnectionId,
  providerId: ProviderId,
  providerName: Schema.String,
  keyParts: KeyParts,
  connectionSettings: Schema.Array(AccountSettingDefinition),
  settings: AccountSettings,
  apiUrl: Schema.NullOr(ProviderApiUrl),
  keyStatus: KeyStatus,
  /** The key's last four characters; none for a short key, or one saved before sbx kept them. */
  keyEnding: Schema.NullOr(Schema.String),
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
  /** Where sandboxes without a repository run: the one picked, else the first connected. */
  isDefault: Schema.Boolean,
});
export type ConnectionDetails = typeof ConnectionDetails.Type;

/** The last part of what the connection's latest base image build printed. */
export const BaseImageLog = Schema.Struct({ log: Schema.String });

const Key = Schema.RedactedFromValue(ApiKey);

export const AddConnection = Schema.Struct({
  providerId: ProviderId,
  key: Key,
  apiUrl: Schema.NullOr(ProviderApiUrl),
  settings: AccountSettings,
});
export type AddConnection = typeof AddConnection.Type;

export const ReplaceConnectionKey = Schema.Struct({ key: Key });

/** A key, never saved, to read what settings it reveals or offers, at the provider's address. */
export const DetectConnectionSettings = Schema.Struct({
  key: Key,
  apiUrl: Schema.NullOr(ProviderApiUrl),
});
export type DetectConnectionSettings = typeof DetectConnectionSettings.Type;

export const ListConnectionSettingChoices = Schema.Struct({
  key: Key,
  apiUrl: Schema.NullOr(ProviderApiUrl),
  setting: Schema.String,
  settings: AccountSettings,
});
export type ListConnectionSettingChoices = typeof ListConnectionSettingChoices.Type;

const connectionParams = { connectionId: ConnectionId };
const providerParams = { providerId: ProviderId };

export class ConnectionApi extends HttpApiGroup.make("connection")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(ConnectionDetails) }),
    HttpApiEndpoint.get("providers", "/providers", {
      success: Schema.Array(ProviderDetails),
    }),
    HttpApiEndpoint.post("add", "/", {
      payload: AddConnection,
      success: ConnectionDetails,
      error: [
        ConnectionAlreadyAdded,
        ProviderNotOffered,
        ConnectionSettingInvalid,
        ConnectionKeyRejected,
      ],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.post("testKey", "/test-key", {
      payload: AddConnection,
      error: [
        ProviderNotOffered,
        ConnectionKeyRejected,
        ConnectionSettingInvalid,
        ProviderNotReached,
      ],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.post("detectSettings", "/providers/:providerId/detect", {
      params: providerParams,
      payload: DetectConnectionSettings,
      success: AccountSettings,
      error: [
        ProviderNotOffered,
        ConnectionKeyRejected,
        ConnectionSettingInvalid,
        ProviderNotReached,
      ],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.post("settingChoices", "/providers/:providerId/setting-choices", {
      params: providerParams,
      payload: ListConnectionSettingChoices,
      success: Schema.Array(SettingChoice),
      error: [
        ProviderNotOffered,
        ConnectionKeyRejected,
        ConnectionSettingInvalid,
        ProviderNotReached,
      ],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.put("replaceKey", "/:connectionId/key", {
      params: connectionParams,
      payload: ReplaceConnectionKey,
      success: ConnectionDetails,
      error: [ConnectionNotFound, ConnectionKeyRejected, ConnectionSettingInvalid],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.post("checkKey", "/:connectionId/check", {
      params: connectionParams,
      success: ConnectionDetails,
      error: [ConnectionNotFound, ConnectionKeyNotChecked],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.post("buildBaseImage", "/:connectionId/base-image", {
      params: connectionParams,
      success: ConnectionDetails,
      error: [ConnectionNotFound, BaseImageBuilding],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.get("baseImageLog", "/:connectionId/base-image/log", {
      params: connectionParams,
      success: BaseImageLog,
      error: [ConnectionNotFound],
    }),
    HttpApiEndpoint.put("setDefaultConnection", "/:connectionId/default", {
      params: connectionParams,
      success: ConnectionDetails,
      error: [ConnectionNotFound],
    }).annotate(RequiredAction, "manageConnections"),
    HttpApiEndpoint.delete("remove", "/:connectionId", {
      params: connectionParams,
      error: [ConnectionNotFound, ConnectionInUse],
    }).annotate(RequiredAction, "manageConnections"),
  )
  .middleware(Authentication)
  .prefix("/api/connections") {}
