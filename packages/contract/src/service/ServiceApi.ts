import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { ServiceAccountId } from "../ids.ts";
import { ApiKey, KeyStatus } from "../key/fields.ts";
import {
  ServiceAccountAlreadyAdded,
  ServiceAccountInUse,
  ServiceAccountKeyRejected,
  ServiceAccountNotFound,
  ServiceAccountSettingInvalid,
  ServiceNotOffered,
  ServiceNotReached,
} from "./errors.ts";
import {
  ServiceAccountSettingDefinition,
  ServiceAccountSettings,
  ServiceId,
  ServiceSettingChoice,
} from "./fields.ts";

export const ServiceDetails = Schema.Struct({
  id: ServiceId,
  name: Schema.String,
  /** One label per part of its key, in order; most have one (`["API key"]`). */
  keyParts: Schema.Array(Schema.String),
  keyGuideUrl: Schema.NullOr(Schema.String),
  accountSettings: Schema.Array(ServiceAccountSettingDefinition),
});
export type ServiceDetails = typeof ServiceDetails.Type;

/** One of the organization's service accounts; its key is never sent back. */
export const ServiceAccountDetails = Schema.Struct({
  id: ServiceAccountId,
  serviceId: ServiceId,
  serviceName: Schema.String,
  keyParts: Schema.Array(Schema.String),
  accountSettings: Schema.Array(ServiceAccountSettingDefinition),
  settings: ServiceAccountSettings,
  /** Where the service answers for this account; null for its own address. */
  baseUrl: Schema.NullOr(Schema.String),
  keyStatus: KeyStatus,
  /** While the service is known to be down: when sbx tries it again. */
  unavailableUntil: Schema.NullOr(Schema.Date),
  /** Why the account can't be removed now; null when it can. */
  inUse: Schema.NullOr(Schema.String),
});
export type ServiceAccountDetails = typeof ServiceAccountDetails.Type;

const Key = Schema.RedactedFromValue(ApiKey);

export const AddServiceAccount = Schema.Struct({
  serviceId: ServiceId,
  key: Key,
  settings: ServiceAccountSettings,
});
export type AddServiceAccount = typeof AddServiceAccount.Type;

export const ReplaceServiceAccountKey = Schema.Struct({ key: Key });

export const DetectServiceSettings = Schema.Struct({ key: Key });

export const ListServiceSettingChoices = Schema.Struct({
  key: Key,
  setting: Schema.String,
  settings: ServiceAccountSettings,
});

const serviceParams = { serviceId: ServiceId };
const serviceAccountParams = { serviceAccountId: ServiceAccountId };

export class ServiceApi extends HttpApiGroup.make("service")
  .add(
    HttpApiEndpoint.get("services", "/", { success: Schema.Array(ServiceDetails) }),
    HttpApiEndpoint.post("detectSettings", "/:serviceId/detect", {
      params: serviceParams,
      payload: DetectServiceSettings,
      success: ServiceAccountSettings,
      error: [
        ServiceNotOffered,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
        ServiceNotReached,
      ],
    }),
    HttpApiEndpoint.post("settingChoices", "/:serviceId/setting-choices", {
      params: serviceParams,
      payload: ListServiceSettingChoices,
      success: Schema.Array(ServiceSettingChoice),
      error: [
        ServiceNotOffered,
        ServiceAccountKeyRejected,
        ServiceAccountSettingInvalid,
        ServiceNotReached,
      ],
    }),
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
    }),
    HttpApiEndpoint.put("replaceAccountKey", "/accounts/:serviceAccountId/key", {
      params: serviceAccountParams,
      payload: ReplaceServiceAccountKey,
      success: ServiceAccountDetails,
      error: [ServiceAccountNotFound, ServiceAccountKeyRejected, ServiceAccountSettingInvalid],
    }),
    HttpApiEndpoint.post("checkAccount", "/accounts/:serviceAccountId/check", {
      params: serviceAccountParams,
      success: ServiceAccountDetails,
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
    }),
  )
  .middleware(Authentication)
  .prefix("/api/services") {}
