import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type AccountSettings, KeyStatuses } from "../key/fields.ts";
import { type OpenSetting, type ServiceId, ServiceRecipes } from "./fields.ts";
import type { ServiceAccountDetails } from "./ServiceApi.ts";

/** The settings an account at the service may leave to each recipe, by name. */
export const openSettingsOf = (serviceId: ServiceId): Readonly<Record<string, OpenSetting>> =>
  ServiceRecipes[serviceId].openSettings ?? {};

const isUnset = (accountSettings: AccountSettings, setting: string) =>
  (accountSettings[setting] ?? "").trim() === "";

/** The settings this account leaves to each recipe, in the order they are picked. */
export const settingsLeftOpen = (serviceId: ServiceId, accountSettings: AccountSettings) =>
  Object.entries(openSettingsOf(serviceId))
    .filter(([setting]) => isUnset(accountSettings, setting))
    .map(([setting, { option }]) => ({ setting, option }));

/**
 * The settings the account leaves open, for listing what its key reaches: one that `dependsOn`
 * another left open (a project's environment) can only be listed once a recipe names that.
 */
export const openSettingsToList = (
  serviceAccountDetails: Pick<
    ServiceAccountDetails,
    "serviceId" | "settings" | "keyStatus" | "accountSettings"
  >,
) => {
  const { serviceId, settings, keyStatus, accountSettings } = serviceAccountDetails;
  if (keyStatus !== KeyStatuses.Accepted) return [];
  const leftOpen = settingsLeftOpen(serviceId, settings);
  return leftOpen.map(({ setting, option }) => {
    const definition = accountSettings.find(({ name }) => name === setting);
    const dependsOn = leftOpen.find((open) => open.setting === definition?.dependsOn);
    return { setting, option, dependsOn };
  });
};

/** A setting neither the account nor the recipe names, or which they name differently. */
export type SettingRefusal = { readonly setting: string; readonly message: string };

/**
 * The settings a recipe's service is made with: the account's, and what its options name of the
 * ones the account leaves open. An account that picked a value keeps recipes to it.
 */
export const settingsWithRecipe = (
  serviceId: ServiceId,
  accountSettings: AccountSettings,
  options: Schema.JsonObject,
): Result.Result<AccountSettings, SettingRefusal> => {
  const settings: Record<string, string> = { ...accountSettings };
  for (const [setting, { option, overridesAccount }] of Object.entries(openSettingsOf(serviceId))) {
    const named = options[option];
    const picked = accountSettings[setting];
    if (picked === undefined || isUnset(accountSettings, setting)) {
      if (!Schema.is(Schema.String)(named)) {
        return Result.fail({
          setting,
          message: `Name the ${serviceId} ${setting} under with: ${option}.`,
        });
      }
      settings[setting] = named;
      continue;
    }
    if (named === undefined || named === picked || overridesAccount === true) continue;
    return Result.fail({
      setting,
      message: `The ${serviceId} account only uses the ${setting} ${picked}. Leave out with: ${option}.`,
    });
  }
  return Result.succeed(settings);
};
