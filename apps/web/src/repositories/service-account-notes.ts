import {
  KeyStatus,
  KeyStatuses,
  recipeServiceLocations,
  ServiceAccountSettings,
  ServiceId,
} from "@sbx/contract";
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
      settings: ServiceAccountSettings,
      accountSettings: Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.String })),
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

interface ServiceAccountNote {
  readonly severity: ServiceAccountNoteSeverity;
  /** Shown on the `service:` line. */
  readonly message: string;
  /** Shown under the editor, after `services.<name>`. */
  readonly summary: string;
}

const noteOf = (
  serviceId: ServiceId,
  recipeServiceContext: RecipeServiceContext,
): ServiceAccountNote => {
  const offeredService = recipeServiceContext.offeredServices.find(({ id }) => id === serviceId);
  if (offeredService === undefined) {
    return {
      severity: ServiceAccountNoteSeverities.Error,
      message: `${serviceId} isn't offered here, or was turned off; sandboxes can't get this resource.`,
      summary: `${serviceId} isn't offered`,
    };
  }
  const { name } = offeredService;
  const account = recipeServiceContext.accounts.find((each) => each.serviceId === serviceId);
  if (account === undefined) {
    return {
      severity: ServiceAccountNoteSeverities.Warning,
      message: `No ${name} account yet. Add one under Settings → Services before starting a sandbox; saving still works.`,
      summary: `no ${name} account`,
    };
  }
  switch (account.keyStatus) {
    case KeyStatuses.Rejected:
      return {
        severity: ServiceAccountNoteSeverities.Warning,
        message: `The ${name} key was rejected; replace it under Settings → Services.`,
        summary: `${name} key rejected`,
      };
    case KeyStatuses.Unchecked:
      return {
        severity: ServiceAccountNoteSeverities.Warning,
        message: `The ${name} key hasn't been checked yet; check it under Settings → Services.`,
        summary: `${name} key not checked`,
      };
    case KeyStatuses.Accepted: {
      const settings = account.accountSettings.map(
        ({ name: setting, label }) => `${label.toLowerCase()} ${account.settings[setting] ?? ""}`,
      );
      return {
        severity: ServiceAccountNoteSeverities.Connected,
        message: [name, ...settings, "key accepted"].join(" · "),
        summary: "connected",
      };
    }
  }
};

/** A note on each recipe service's `service:` line: its account's state, or why it has none. */
export const serviceAccountNotes = (sbxYaml: string, recipeServiceContext: RecipeServiceContext) =>
  recipeServiceLocations(sbxYaml).map(({ name, serviceId, from, to }) => {
    const { severity, message, summary } = noteOf(serviceId, recipeServiceContext);
    return { name, from, to, severity, message, summary };
  });
