import {
  type AccountSettings,
  openSettingsToList,
  recipeServiceLocations,
  type ServiceAccountDetails,
  type ServiceAccountId,
} from "@sbx/contract";
import { queryOptions, useQueries } from "@tanstack/react-query";
import * as Schema from "effect/Schema";

import { runApi } from "../shared/run-api.ts";

const FRESH_FOR = 5 * 60 * 1000;

const openSettingChoicesQuery = (
  serviceAccountId: ServiceAccountId,
  setting: string,
  accountSettings: AccountSettings,
) =>
  queryOptions({
    queryKey: ["open-setting-choices", serviceAccountId, setting, accountSettings],
    queryFn: ({ signal }) =>
      runApi(
        (client) =>
          client.service.openSettingChoices({
            params: { serviceAccountId },
            payload: { setting, settings: accountSettings },
          }),
        signal,
      ),
    staleTime: FRESH_FOR,
  });

type ListedSetting = {
  readonly serviceAccount: ServiceAccountDetails;
  readonly setting: string;
  /** What the recipe names of the settings this one depends on. */
  readonly within: AccountSettings;
};

const useChoices = (listedSettings: ReadonlyArray<ListedSetting>) =>
  useQueries({
    queries: listedSettings.map(({ serviceAccount, setting, within }) =>
      openSettingChoicesQuery(serviceAccount.id, setting, within),
    ),
    combine: (answers) =>
      listedSettings.flatMap(({ serviceAccount: { serviceId }, setting, within }, index) => {
        const choices = answers[index]?.data;
        if (choices === undefined) return [];
        return [{ serviceId, setting, within, choices }];
      }),
  });

/**
 * What the recipe can name for each setting the accounts leave open. One that depends on another
 * (a project's environment) is listed for each project the recipe names, once it is a known one, so
 * a half-typed project asks nothing.
 */
export const useOpenSettingChoices = (
  serviceAccounts: ReadonlyArray<ServiceAccountDetails>,
  sbxYaml: string,
) => {
  const open = serviceAccounts.flatMap((serviceAccount) =>
    openSettingsToList(serviceAccount).map((openSetting) => ({ serviceAccount, ...openSetting })),
  );
  const independent = useChoices(
    open
      .filter(({ dependsOn }) => dependsOn === undefined)
      .map(({ serviceAccount, setting }) => ({ serviceAccount, setting, within: {} })),
  );
  const recipeServices = recipeServiceLocations(sbxYaml);
  const dependent = useChoices(
    open.flatMap(({ serviceAccount, setting, dependsOn }) => {
      if (dependsOn === undefined) return [];
      const known = independent.find(
        (each) => each.serviceId === serviceAccount.serviceId && each.setting === dependsOn.setting,
      );
      const named = new Set(
        recipeServices
          .filter(({ serviceId }) => serviceId === serviceAccount.serviceId)
          .map(({ options }) => options[dependsOn.option])
          .filter(Schema.is(Schema.String)),
      );
      return [...named]
        .filter((value) => known?.choices.some((choice) => choice.value === value))
        .map((value) => ({ serviceAccount, setting, within: { [dependsOn.setting]: value } }));
    }),
  );
  return [...independent, ...dependent];
};
