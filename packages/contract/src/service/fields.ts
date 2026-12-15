import * as Schema from "effect/Schema";

/** The outside services where sbx makes a resource for each sandbox. */
export const Services = {
  Neon: "neon",
  PlanetScale: "planetscale",
  Tinybird: "tinybird",
  Infisical: "infisical",
} as const;

export const ServiceId = Schema.Literals(Object.values(Services));
export type ServiceId = typeof ServiceId.Type;

const serviceIds = Object.values(Services);
export const serviceIdList = `${serviceIds.slice(0, -1).join(", ")} or ${serviceIds.at(-1)}`;

/** One output a service hands the app; a secret one is kept in the secret store. */
export interface ServiceOutputDefinition {
  readonly secret: boolean;
  readonly description: string;
}

/**
 * What a recipe can say about one service: its options under `with`, decoded to the service's own
 * type, and the outputs `${services.<name>.<output>}` can name, which its client returns exactly.
 */
export interface ServiceRecipeDefinition<Options extends Schema.Top, Output extends string> {
  /** What each sandbox gets from it. */
  readonly description: string;
  readonly options: Options;
  readonly outputs: Readonly<Record<Output, ServiceOutputDefinition>>;
}

const PostgresName = Schema.String.check(
  Schema.isNonEmpty({ message: "Name it" }),
  Schema.isPattern(/^[^\s]+$/u, { message: "Write it without spaces" }),
);

export const NeonOptions = Schema.Struct({
  database: Schema.optionalKey(
    PostgresName.annotate({
      description:
        "The database the outputs connect to; the branch's only database when left out. It must be on the project's default branch, which each resource is made from.",
    }),
  ),
  role: Schema.optionalKey(
    PostgresName.annotate({
      description: "The role the outputs connect as; the database's owner when left out.",
    }),
  ),
});
export type NeonOptions = typeof NeonOptions.Type;

export const NeonOutput = Schema.Literals([
  "url",
  "directUrl",
  "host",
  "database",
  "user",
  "password",
]);
export type NeonOutput = typeof NeonOutput.Type;

const neonRecipe: ServiceRecipeDefinition<typeof NeonOptions, NeonOutput> = {
  description: "A Neon branch per sandbox, made from the project's default branch with its data",
  options: NeonOptions,
  outputs: {
    url: {
      secret: true,
      description: "The resource's pooled Postgres connection URL, with its password",
    },
    directUrl: {
      secret: true,
      description: "The direct URL, for replication (Electric) and other session features",
    },
    host: { secret: false, description: "The resource's pooled host" },
    database: { secret: false, description: "The database's name" },
    user: { secret: false, description: "The role the URL connects as" },
    password: { secret: true, description: "The role's password" },
  },
};

const BranchName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u, {
    message: "Name a branch: lowercase letters, digits and dashes",
  }),
);

export const PlanetScaleOptions = Schema.Struct({
  parent: Schema.optionalKey(
    BranchName.annotate({
      description:
        "The branch each resource is made from; the database's default branch when left out. A resource gets its schema, not its data.",
    }),
  ),
});
export type PlanetScaleOptions = typeof PlanetScaleOptions.Type;

export const PlanetScaleOutput = Schema.Literals([
  "url",
  "host",
  "database",
  "username",
  "password",
]);
export type PlanetScaleOutput = typeof PlanetScaleOutput.Type;

const planetScaleRecipe: ServiceRecipeDefinition<typeof PlanetScaleOptions, PlanetScaleOutput> = {
  description: "A PlanetScale branch per sandbox, in the database the account names",
  options: PlanetScaleOptions,
  outputs: {
    url: { secret: true, description: "The resource's connection URL, with its password" },
    host: { secret: false, description: "The resource's host" },
    database: { secret: false, description: "The database's name" },
    username: { secret: false, description: "The user the URL connects as" },
    password: { secret: true, description: "The user's password, made for this resource" },
  },
};

export const TinybirdOptions = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Literals(["none", "last-partition"]).annotate({
      description:
        "What data each resource starts with: none (the default), or the last partition of every Data Source",
    }),
  ),
});
export type TinybirdOptions = typeof TinybirdOptions.Type;

export const TinybirdOutput = Schema.Literals(["host", "workspace", "token"]);
export type TinybirdOutput = typeof TinybirdOutput.Type;

const tinybirdRecipe: ServiceRecipeDefinition<typeof TinybirdOptions, TinybirdOutput> = {
  description: "A Tinybird branch per sandbox, of the account's workspace",
  options: TinybirdOptions,
  outputs: {
    host: { secret: false, description: "The API host the resource answers at" },
    workspace: { secret: false, description: "The resource's branch name" },
    token: { secret: true, description: "The resource's admin token" },
  },
};

const EnvironmentSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u, {
    message: "Name an environment by its slug: lowercase letters, digits and dashes",
  }),
);

export const InfisicalOptions = Schema.Struct({
  from: Schema.optionalKey(
    EnvironmentSlug.annotate({
      description:
        "The environment of the account's project each resource copies its secrets from; the account's environment when left out.",
    }),
  ),
});
export type InfisicalOptions = typeof InfisicalOptions.Type;

export const InfisicalOutput = Schema.Literals([
  "url",
  "projectId",
  "environment",
  "clientId",
  "clientSecret",
]);
export type InfisicalOutput = typeof InfisicalOutput.Type;

const infisicalRecipe: ServiceRecipeDefinition<typeof InfisicalOptions, InfisicalOutput> = {
  description:
    "An Infisical project per sandbox, with a copy of the secrets of the account's project and a client secret of its own for the account's sandbox identity",
  options: InfisicalOptions,
  outputs: {
    url: { secret: false, description: "The Infisical the resource's project is on" },
    projectId: { secret: false, description: "The resource's project" },
    environment: { secret: false, description: "Its environment's slug, the source's" },
    clientId: {
      secret: false,
      description:
        "The Universal Auth client id of the identity every sandbox of the account shares",
    },
    clientSecret: { secret: true, description: "That identity's client secret for this resource" },
  },
};

export const ServiceRecipes = {
  [Services.Neon]: neonRecipe,
  [Services.PlanetScale]: planetScaleRecipe,
  [Services.Tinybird]: tinybirdRecipe,
  [Services.Infisical]: infisicalRecipe,
};

const NEON_RECIPE_SERVICE = {
  title: Services.Neon,
  description: neonRecipe.description,
};

const NeonRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Neon).annotate({
    description: NEON_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(NeonOptions),
}).annotate(NEON_RECIPE_SERVICE);

const PLANET_SCALE_RECIPE_SERVICE = {
  title: Services.PlanetScale,
  description: planetScaleRecipe.description,
};

const PlanetScaleRecipeService = Schema.Struct({
  service: Schema.Literal(Services.PlanetScale).annotate({
    description: PLANET_SCALE_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(PlanetScaleOptions),
}).annotate(PLANET_SCALE_RECIPE_SERVICE);

const TINYBIRD_RECIPE_SERVICE = {
  title: Services.Tinybird,
  description: tinybirdRecipe.description,
};

const TinybirdRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Tinybird).annotate({
    description: TINYBIRD_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(TinybirdOptions),
}).annotate(TINYBIRD_RECIPE_SERVICE);

const INFISICAL_RECIPE_SERVICE = {
  title: Services.Infisical,
  description: infisicalRecipe.description,
};

const InfisicalRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Infisical).annotate({
    description: INFISICAL_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(InfisicalOptions),
}).annotate(INFISICAL_RECIPE_SERVICE);

/**
 * One service under `services:` in sbx.yaml, a member per service, so its options decode to that
 * service's own type and the editor's schema has a branch per `service`. The editor's completion
 * names each branch by its title, and an untitled one reads "object".
 */
export const RecipeService = Schema.Union([
  NeonRecipeService,
  PlanetScaleRecipeService,
  TinybirdRecipeService,
  InfisicalRecipeService,
]).annotate({ message: `Name its service: ${serviceIdList}` });
export type RecipeService = typeof RecipeService.Type;

/**
 * Where a service resource is: `creating` from when it is recorded until it is made, `ready` with
 * its outputs, `failed` when the service refused it, `detached` when the recipe no longer names it
 * (kept, out of the app's env), `deleting` once a person or the sandbox's delete asked for it.
 */
export const ServiceResourceStatuses = {
  Creating: "creating",
  Ready: "ready",
  Failed: "failed",
  Detached: "detached",
  Deleting: "deleting",
} as const;

export const ServiceResourceStatus = Schema.Literals(Object.values(ServiceResourceStatuses));
export type ServiceResourceStatus = typeof ServiceResourceStatus.Type;

export type ServiceOptions<Id extends ServiceId> = (typeof ServiceRecipes)[Id]["options"]["Type"];

export type ServiceOutput<Id extends ServiceId> = keyof (typeof ServiceRecipes)[Id]["outputs"] &
  string;

/** A service account's settings, by setting name (such as the Neon project to make resources in). */
export const ServiceAccountSettings = Schema.Record(Schema.String, Schema.String);
export type ServiceAccountSettings = typeof ServiceAccountSettings.Type;

export const ServiceSettingChoice = Schema.Struct({ value: Schema.String, label: Schema.String });
export type ServiceSettingChoice = typeof ServiceSettingChoice.Type;

/** Where a setting's values come from: its own fixed list, or the service, asked with the key. */
export const ServiceSettingChoices = Schema.Literals(["fixed", "listed"]);
export type ServiceSettingChoices = typeof ServiceSettingChoices.Type;

/** One setting a service account needs, as the `services` row describes it. */
export const ServiceAccountSettingDefinition = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  choices: ServiceSettingChoices,
  fixed: Schema.optionalKey(Schema.Array(ServiceSettingChoice)),
  /** A fixed setting that also takes an https URL of the person's own (a region not listed). */
  otherUrl: Schema.optionalKey(Schema.Boolean),
  /** A listed setting whose choices need this setting chosen first. */
  dependsOn: Schema.optionalKey(Schema.String),
});
export type ServiceAccountSettingDefinition = typeof ServiceAccountSettingDefinition.Type;
