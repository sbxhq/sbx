import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RequiredAction } from "../organization/roles.ts";
import { Authentication } from "../account/AccountApi.ts";
import { ServiceAccountId } from "../ids.ts";
import {
  AccountSettingDefinition,
  AccountSettings,
  ApiKey,
  KeyStatus,
  SettingChoice,
} from "../key/fields.ts";
import {
  ServiceAccountAlreadyAdded,
  ServiceAccountInUse,
  ServiceAccountKeyRejected,
  ServiceAccountNotFound,
  ServiceAccountSettingInvalid,
  ServiceNotOffered,
  ServiceNotReached,
} from "./errors.ts";
import { ServiceId } from "./fields.ts";

export const ServiceDetails = Schema.Struct({
  id: ServiceId,
  name: Schema.String,
  /** One label per part of its key, in order; most have one (`["API key"]`). */
  keyParts: Schema.Array(Schema.String),
  keyGuideUrl: Schema.NullOr(Schema.String),
  accountSettings: Schema.Array(AccountSettingDefinition),
});
export type ServiceDetails = typeof ServiceDetails.Type;

/** One of the organization's service accounts; its key is never sent back. */
export const ServiceAccountDetails = Schema.Struct({
  id: ServiceAccountId,
  serviceId: ServiceId,
  serviceName: Schema.String,
  keyParts: Schema.Array(Schema.String),
  accountSettings: Schema.Array(AccountSettingDefinition),
  settings: AccountSettings,
  /** Where the service answers for this account; null for its own address. */
  baseUrl: Schema.NullOr(Schema.String),
  keyStatus: KeyStatus,
  /** The key's last four characters; none for a short key, or one saved before sbx kept them. */
  keyEnding: Schema.NullOr(Schema.String),
  /** While the service is known to be down: when sbx tries it again. */
  unavailableUntil: Schema.NullOr(Schema.Date),
  /** Why the account can't be removed now; null when it can. */
  inUse: Schema.NullOr(Schema.String),
  /** How many sandboxes have a resource made with it. */
  sandboxCount: Schema.Int,
});
export type ServiceAccountDetails = typeof ServiceAccountDetails.Type;

const Key = Schema.RedactedFromValue(ApiKey);

export const AddServiceAccount = Schema.Struct({
  serviceId: ServiceId,
  key: Key,
  settings: AccountSettings,
});
export type AddServiceAccount = typeof AddServiceAccount.Type;

export const ReplaceServiceAccountKey = Schema.Struct({ key: Key });

export const DetectServiceSettings = Schema.Struct({ key: Key });

/** A key to check with the settings it will be used with, without saving it. */
export const TestServiceKey = Schema.Struct({ key: Key, settings: AccountSettings });

export const ListServiceSettingChoices = Schema.Struct({
  key: Key,
  setting: Schema.String,
  settings: AccountSettings,
});

/** A setting the account leaves open, and the settings a recipe names before it. */
export const ListOpenSettingChoices = Schema.Struct({
  setting: Schema.String,
  settings: AccountSettings,
});

const serviceParams = { serviceId: ServiceId };
const serviceAccountParams = { serviceAccountId: ServiceAccountId };

export class ServiceApi extends HttpApiGroup.make("service")
  .add(
    HttpApiEndpoint.get("services", "/", { success: Schema.Array(ServiceDetails) }),
    HttpApiEndpoint.post("detectSettings", "/:serviceId/detect", {
      params: serviceParams,
      payload: DetectServiceSettings,
      success: AccountSettings,
      error: [
        ServiceNotOffered,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
        ServiceNotReached,
      ],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    HttpApiEndpoint.post("settingChoices", "/:serviceId/setting-choices", {
      params: serviceParams,
      payload: ListServiceSettingChoices,
      success: Schema.Array(SettingChoice),
      error: [
        ServiceNotOffered,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
        ServiceNotReached,
      ],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    HttpApiEndpoint.post("testKey", "/:serviceId/test-key", {
      params: serviceParams,
      payload: TestServiceKey,
      error: [
        ServiceNotOffered,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
        ServiceNotReached,
      ],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    HttpApiEndpoint.get("accounts", "/accounts", {
      success: Schema.Array(ServiceAccountDetails),
    }),
    HttpApiEndpoint.post("addAccount", "/accounts", {
      payload: AddServiceAccount,
      success: ServiceAccountDetails,
      error: [
        ServiceAccountAlreadyAdded,
        ServiceNotOffered,
        ServiceAccountSettingInvalid,
        ServiceAccountKeyRejected,
      ],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    HttpApiEndpoint.put("replaceAccountKey", "/accounts/:serviceAccountId/key", {
      params: serviceAccountParams,
      payload: ReplaceServiceAccountKey,
      success: ServiceAccountDetails,
      error: [ServiceAccountNotFound, ServiceAccountKeyRejected, ServiceAccountSettingInvalid],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    HttpApiEndpoint.post("checkAccount", "/accounts/:serviceAccountId/check", {
      params: serviceAccountParams,
      success: ServiceAccountDetails,
      error: [
        ServiceAccountNotFound,
        ServiceNotReached,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
      ],
    }).annotate(RequiredAction, "manageServiceAccounts"),
    // Every member writes recipes, so every member may read what one can name.
    HttpApiEndpoint.post("openSettingChoices", "/accounts/:serviceAccountId/setting-choices", {
      params: serviceAccountParams,
      payload: ListOpenSettingChoices,
      success: Schema.Array(SettingChoice),
      error: [
        ServiceAccountNotFound,
        ServiceNotReached,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
      ],
    }),
    HttpApiEndpoint.delete("removeAccount", "/accounts/:serviceAccountId", {
      params: serviceAccountParams,
      error: [ServiceAccountNotFound, ServiceAccountInUse],
    }).annotate(RequiredAction, "manageServiceAccounts"),
  )
  .middleware(Authentication)
  .prefix("/api/services") {}
