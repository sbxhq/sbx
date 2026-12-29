import {
  KeyStatus,
  KeyStatuses,
  recipeServiceLocations,
  SettingChoice,
  settingsWithRecipe,
  AccountSettings,
  ServiceId,
} from "@sbx/contract";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * What the sbx.yaml editor knows of the organization's services, sent to its language server
 * whenever it changes.
 */
export const RecipeServiceContext = Schema.Struct({
  offeredServices: Schema.Array(Schema.Struct({ id: ServiceId, name: Schema.String })),
  accounts: Schema.Array(
    Schema.Struct({
      serviceId: ServiceId,
      keyStatus: KeyStatus,
      settings: AccountSettings,
      accountSettings: Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.String })),
      /** What a recipe can name for each setting the account leaves open, `within` the others it names. */
      choices: Schema.Array(
        Schema.Struct({
          setting: Schema.String,
          within: AccountSettings,
          choices: Schema.Array(SettingChoice),
        }),
      ),
    }),
  ),
});
export type RecipeServiceContext = typeof RecipeServiceContext.Type;

export const ServiceAccountNoteSeverities = {
  Connected: "connected",
  Warning: "warning",
  Error: "error",
} as const;

type ServiceAccountNoteSeverity =
  (typeof ServiceAccountNoteSeverities)[keyof typeof ServiceAccountNoteSeverities];

type ServiceAccountNote = {
  readonly severity: ServiceAccountNoteSeverity;
  /** Shown on the `service:` line. */
  readonly message: string;
  /** Shown under the editor, after `services.<name>`. */
  readonly summary: string;
};

const noteOf = (
  serviceId: ServiceId,
  options: Schema.JsonObject,
  recipeServiceContext: RecipeServiceContext,
): ServiceAccountNote => {
  const offeredService = recipeServiceContext.offeredServices.find(({ id }) => id === serviceId);
  if (offeredService === undefined) {
    return {
      severity: ServiceAccountNoteSeverities.Error,
      message: `${serviceId} isn't offered here.`,
      summary: `${serviceId} isn't offered`,
    };
  }
  const { name } = offeredService;
  const account = recipeServiceContext.accounts.find((each) => each.serviceId === serviceId);
  if (account === undefined) {
    return {
      severity: ServiceAccountNoteSeverities.Warning,
      message: `${name} isn't connected. Add it in Settings → Services.`,
      summary: `no ${name} account`,
    };
  }
  switch (account.keyStatus) {
    case KeyStatuses.Rejected:
      return {
        severity: ServiceAccountNoteSeverities.Warning,
        message: `${name} key rejected. Replace it in Settings → Services.`,
        summary: `${name} key rejected`,
      };
    case KeyStatuses.Unchecked:
      return {
        severity: ServiceAccountNoteSeverities.Warning,
        message: `${name} key not checked. Check it in Settings → Services.`,
        summary: `${name} key not checked`,
      };
    case KeyStatuses.Accepted: {
      const recipeSettings = settingsWithRecipe(serviceId, account.settings, options);
      if (Result.isFailure(recipeSettings)) {
        return {
          severity: ServiceAccountNoteSeverities.Warning,
          message: recipeSettings.failure.message,
          summary: `${name} needs its ${recipeSettings.failure.setting}`,
        };
      }
      const settings = account.accountSettings.map(
        ({ name: setting, label }) =>
          `${label.toLowerCase()} ${recipeSettings.success[setting] ?? ""}`,
      );
      return {
        severity: ServiceAccountNoteSeverities.Connected,
        message: [name, ...settings].join(" · "),
        summary: "connected",
      };
    }
  }
};

/** A note on each recipe service's `service:` line: its account's state, or why it has none. */
export const serviceAccountNotes = (sbxYaml: string, recipeServiceContext: RecipeServiceContext) =>
  recipeServiceLocations(sbxYaml).map(({ name, serviceId, options, from, to }) => {
    const { severity, message, summary } = noteOf(serviceId, options, recipeServiceContext);
    return { name, from, to, severity, message, summary };
  });
