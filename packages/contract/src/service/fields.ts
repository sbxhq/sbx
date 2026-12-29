import * as Schema from "effect/Schema";

/** The outside services where sbx makes a resource for each sandbox. */
export const Services = {
  Neon: "neon",
  PlanetScale: "planetscale",
  Tinybird: "tinybird",
  Infisical: "infisical",
  Supabase: "supabase",
  Upstash: "upstash",
  OpenRouter: "openrouter",
  Turso: "turso",
  R2: "r2",
  D1: "d1",
  OpenSearch: "opensearch",
  Meilisearch: "meilisearch",
  Turbopuffer: "turbopuffer",
  Doppler: "doppler",
} as const;

export const ServiceId = Schema.Literals(Object.values(Services));
export type ServiceId = typeof ServiceId.Type;

const serviceIds = Object.values(Services);
export const serviceIdList = `${serviceIds.slice(0, -1).join(", ")} or ${serviceIds.at(-1)}`;

/** One output a service hands the app; a secret one is kept in the secret store. */
export type ServiceOutputDefinition = {
  readonly secret: boolean;
  readonly description: string;
};

export type ServiceKind =
  | "database"
  | "cache"
  | "storage"
  | "search"
  | "ai"
  | "analytics"
  | "secrets";

/**
 * What a recipe can say about one service: its options under `with`, decoded to the service's own
 * type, and the outputs `${services.<name>.<output>}` can name, which its client returns exactly.
 */
export type ServiceRecipeDefinition<Options extends Schema.Top, Output extends string> = {
  /** What each sandbox gets from it. */
  readonly description: string;
  /** The same, short enough for a row in the web app. */
  readonly summary: string;
  /** What it makes, which picks its icon in the web app. */
  readonly kind: ServiceKind;
  readonly options: Options;
  readonly outputs: Readonly<Record<Output, ServiceOutputDefinition>>;
  /** The account settings an account may leave open, by name, each before one that depends on it. */
  readonly openSettings?: Readonly<Record<string, OpenSetting<keyof Options["Type"] & string>>>;
};

/** An account setting each recipe picks for itself where the account leaves it open. */
export type OpenSetting<Option extends string = string> = {
  /** The option under `with` that names it. */
  readonly option: Option;
  /** Whether a recipe may also name another value than the one the account picked. */
  readonly overridesAccount?: true;
};

/** A project or database of the account's, as the service addresses it. */
const AccountPlace = Schema.String.check(
  Schema.isPattern(/^[^\s/]+$/u, { message: "Write it as the service does, without spaces" }),
);

const PostgresName = Schema.String.check(
  Schema.isNonEmpty({ message: "Name it" }),
  Schema.isPattern(/^[^\s]+$/u, { message: "Write it without spaces" }),
);

export const NeonOptions = Schema.Struct({
  project: Schema.optionalKey(
    AccountPlace.annotate({
      description:
        "The Neon project to branch, by its id. Needed when the account leaves it to each recipe.",
    }),
  ),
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
  summary: "A database branch per sandbox",
  kind: "database",
  description: "A Neon branch per sandbox, made from the project's default branch with its data",
  options: NeonOptions,
  openSettings: { project: { option: "project" } },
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
  database: Schema.optionalKey(
    AccountPlace.annotate({
      description: "The database to branch. Needed when the account leaves it to each recipe.",
    }),
  ),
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
  summary: "A database branch per sandbox",
  kind: "database",
  description: "A PlanetScale branch per sandbox, in the database the account or the recipe names",
  options: PlanetScaleOptions,
  openSettings: { database: { option: "database" } },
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
  summary: "A workspace branch per sandbox",
  kind: "analytics",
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
  project: Schema.optionalKey(
    AccountPlace.annotate({
      description:
        "The Infisical project to copy, by its id. Needed when the account leaves it to each recipe.",
    }),
  ),
  from: Schema.optionalKey(
    EnvironmentSlug.annotate({
      description:
        "The slug of the project's environment each resource copies its secrets from; the account's environment when left out.",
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
  summary: "A secrets project per sandbox",
  kind: "secrets",
  description:
    "An Infisical project per sandbox, with a copy of the secrets of the account's project and a client secret of its own for the account's sandbox identity",
  options: InfisicalOptions,
  openSettings: {
    project: { option: "project" },
    environment: { option: "from", overridesAccount: true },
  },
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

export const SupabaseOptions = Schema.Struct({
  project: Schema.optionalKey(
    AccountPlace.annotate({
      description:
        "The Supabase project to branch, by its ref. Needed when the account leaves it to each recipe.",
    }),
  ),
  data: Schema.optionalKey(
    Schema.Literals(["none", "copy"]).annotate({
      description:
        "What data each resource starts with: none (the default; the project's migrations still run), or a copy of the project's, which some Supabase plans allow",
    }),
  ),
});
export type SupabaseOptions = typeof SupabaseOptions.Type;

export const SupabaseOutput = Schema.Literals([
  "url",
  "host",
  "port",
  "database",
  "user",
  "password",
  "apiUrl",
  "anonKey",
  "serviceRoleKey",
  "ref",
]);
export type SupabaseOutput = typeof SupabaseOutput.Type;

const supabaseRecipe: ServiceRecipeDefinition<typeof SupabaseOptions, SupabaseOutput> = {
  summary: "A preview branch per sandbox",
  kind: "database",
  description:
    "A Supabase preview branch per sandbox, of the project the account or the recipe names, with its own database, API URL and keys",
  options: SupabaseOptions,
  openSettings: { project: { option: "project" } },
  outputs: {
    url: {
      secret: true,
      description:
        "The resource's Postgres connection URL through the session pooler, with its password",
    },
    host: { secret: false, description: "The pooler's host" },
    port: { secret: false, description: "The pooler's session port" },
    database: { secret: false, description: "The database's name" },
    user: { secret: false, description: "The user the URL connects as" },
    password: { secret: true, description: "The resource's database password" },
    apiUrl: {
      secret: false,
      description: "The resource's API URL, for Supabase's client libraries",
    },
    anonKey: { secret: true, description: "The resource's anon (publishable) key" },
    serviceRoleKey: { secret: true, description: "The resource's service role (secret) key" },
    ref: { secret: false, description: "The resource's project ref" },
  },
};

export const UpstashOptions = Schema.Struct({});
export type UpstashOptions = typeof UpstashOptions.Type;

export const UpstashOutput = Schema.Literals([
  "url",
  "host",
  "port",
  "password",
  "restUrl",
  "restToken",
]);
export type UpstashOutput = typeof UpstashOutput.Type;

const upstashRecipe: ServiceRecipeDefinition<typeof UpstashOptions, UpstashOutput> = {
  summary: "A Redis database per sandbox",
  kind: "cache",
  description: "An empty Upstash Redis database per sandbox, in the region the account names",
  options: UpstashOptions,
  outputs: {
    url: { secret: true, description: "The resource's Redis URL (TLS), with its password" },
    host: { secret: false, description: "The resource's host" },
    port: { secret: false, description: "The resource's Redis port" },
    password: { secret: true, description: "The resource's password" },
    restUrl: { secret: false, description: "The resource's REST URL, for Upstash's SDKs" },
    restToken: { secret: true, description: "The resource's REST token" },
  },
};

export const OpenRouterOptions = Schema.Struct({
  limit: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "The credit limit of each resource's key, in US dollars",
  }),
  limitReset: Schema.optionalKey(
    Schema.Literals(["daily", "weekly", "monthly"]).annotate({
      description: "How often the limit starts over; never when left out",
    }),
  ),
});
export type OpenRouterOptions = typeof OpenRouterOptions.Type;

export const OpenRouterOutput = Schema.Literals(["key", "baseUrl"]);
export type OpenRouterOutput = typeof OpenRouterOutput.Type;

const openRouterRecipe: ServiceRecipeDefinition<typeof OpenRouterOptions, OpenRouterOutput> = {
  summary: "An AI API key per sandbox",
  kind: "ai",
  description: "An OpenRouter API key per sandbox, with the credit limit the recipe sets",
  options: OpenRouterOptions,
  outputs: {
    key: { secret: true, description: "The resource's API key" },
    baseUrl: { secret: false, description: "OpenRouter's OpenAI-compatible API URL" },
  },
};

export const TursoOptions = Schema.Struct({
  from: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[a-z0-9-]+$/u, {
        message: "Name a database: lowercase letters, digits and dashes",
      }),
    ).annotate({
      description:
        "The database in the account's organization each resource is copied from; empty when left out",
    }),
  ),
});
export type TursoOptions = typeof TursoOptions.Type;

export const TursoOutput = Schema.Literals(["url", "authToken"]);
export type TursoOutput = typeof TursoOutput.Type;

const tursoRecipe: ServiceRecipeDefinition<typeof TursoOptions, TursoOutput> = {
  summary: "A SQLite database per sandbox",
  kind: "database",
  description:
    "A Turso database per sandbox, in the account's group, empty or copied from one of its databases",
  options: TursoOptions,
  outputs: {
    url: { secret: false, description: "The resource's libSQL URL" },
    authToken: { secret: true, description: "A full-access token for the resource" },
  },
};

export const R2Options = Schema.Struct({});
export type R2Options = typeof R2Options.Type;

export const R2Output = Schema.Literals([
  "endpoint",
  "bucket",
  "region",
  "accessKeyId",
  "secretAccessKey",
]);
export type R2Output = typeof R2Output.Type;

const r2Recipe: ServiceRecipeDefinition<typeof R2Options, R2Output> = {
  summary: "A storage bucket per sandbox",
  kind: "storage",
  description:
    "An empty Cloudflare R2 bucket per sandbox, with S3 credentials that reach that bucket alone",
  options: R2Options,
  outputs: {
    endpoint: { secret: false, description: "The account's S3 endpoint" },
    bucket: { secret: false, description: "The resource's bucket" },
    region: { secret: false, description: "The region S3 clients sign for: auto" },
    accessKeyId: { secret: false, description: "The resource's S3 access key id" },
    secretAccessKey: { secret: true, description: "The resource's S3 secret access key" },
  },
};

export const D1Options = Schema.Struct({});
export type D1Options = typeof D1Options.Type;

export const D1Output = Schema.Literals(["accountId", "databaseId", "databaseName", "token"]);
export type D1Output = typeof D1Output.Type;

const d1Recipe: ServiceRecipeDefinition<typeof D1Options, D1Output> = {
  summary: "A SQLite database per sandbox",
  kind: "database",
  description:
    "An empty Cloudflare D1 database per sandbox, with an API token for D1's HTTP API; Cloudflare scopes the token to the account's D1 databases, not to one",
  options: D1Options,
  outputs: {
    accountId: { secret: false, description: "The Cloudflare account the resource is in" },
    databaseId: { secret: false, description: "The resource's database id" },
    databaseName: { secret: false, description: "The resource's database name" },
    token: { secret: true, description: "An API token that can write the account's D1 databases" },
  },
};

/** A clone's name adds sbx's prefix, and its marker a suffix; OpenSearch takes up to 255 bytes. */
const IndexName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/u, {
    message: "Name an index: lowercase letters, digits, dots, dashes and underscores",
  }),
  Schema.isMaxLength(200, { message: "Name an index of at most 200 characters" }),
);

export const OpenSearchOptions = Schema.Struct({
  from: Schema.optionalKey(
    Schema.Array(IndexName).annotate({
      description:
        "Indexes of the cluster each resource gets a clone of, under its prefix; none when left out. A clone blocks writes to its source for a moment.",
    }),
  ),
});
export type OpenSearchOptions = typeof OpenSearchOptions.Type;

export const OpenSearchOutput = Schema.Literals(["url", "username", "password", "indexPrefix"]);
export type OpenSearchOutput = typeof OpenSearchOutput.Type;

const openSearchRecipe: ServiceRecipeDefinition<typeof OpenSearchOptions, OpenSearchOutput> = {
  summary: "An index prefix per sandbox",
  kind: "search",
  description:
    "A user per sandbox on the account's OpenSearch cluster, which reaches only the indexes under its own prefix, empty or cloned from the cluster's",
  options: OpenSearchOptions,
  outputs: {
    url: { secret: false, description: "The cluster's URL" },
    username: { secret: false, description: "The resource's user" },
    password: { secret: true, description: "The user's password" },
    indexPrefix: {
      secret: false,
      description: "What the resource's index names start with, such as sbx-…-",
    },
  },
};

export const MeilisearchOptions = Schema.Struct({});
export type MeilisearchOptions = typeof MeilisearchOptions.Type;

export const MeilisearchOutput = Schema.Literals(["url", "apiKey", "indexPrefix"]);
export type MeilisearchOutput = typeof MeilisearchOutput.Type;

const meilisearchRecipe: ServiceRecipeDefinition<typeof MeilisearchOptions, MeilisearchOutput> = {
  summary: "An index prefix per sandbox",
  kind: "search",
  description:
    "An API key per sandbox on the account's Meilisearch, which reaches only the indexes under its own prefix",
  options: MeilisearchOptions,
  outputs: {
    url: { secret: false, description: "The Meilisearch instance's URL" },
    apiKey: { secret: true, description: "The resource's API key" },
    indexPrefix: {
      secret: false,
      description: "What the resource's index names start with, such as sbx-…-",
    },
  },
};

/** A branch's name adds sbx's 31-character prefix, and turbopuffer takes up to 128 characters. */
const NamespaceName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._-]+$/u, {
    message: "Name a namespace: letters, digits, dots, dashes and underscores",
  }),
  Schema.isMaxLength(97, { message: "Name a namespace of at most 97 characters" }),
);

export const TurbopufferOptions = Schema.Struct({
  from: Schema.Array(NamespaceName)
    .check(Schema.isMinLength(1, { message: "Name at least one namespace" }))
    .annotate({
      description:
        "Namespaces of the account each resource gets a copy-on-write branch of, under its prefix",
    }),
});
export type TurbopufferOptions = typeof TurbopufferOptions.Type;

export const TurbopufferOutput = Schema.Literals(["apiKey", "baseUrl", "namespacePrefix"]);
export type TurbopufferOutput = typeof TurbopufferOutput.Type;

const turbopufferRecipe: ServiceRecipeDefinition<typeof TurbopufferOptions, TurbopufferOutput> = {
  summary: "A namespace branch per sandbox",
  kind: "search",
  description:
    "A copy-on-write branch per sandbox of each turbopuffer namespace the recipe names, under the resource's prefix; the outputs hold the account's key, which reaches every namespace of its organization",
  options: TurbopufferOptions,
  outputs: {
    apiKey: { secret: true, description: "The account's API key" },
    baseUrl: { secret: false, description: "The account's region's API URL" },
    namespacePrefix: {
      secret: false,
      description: "What the resource's namespace names start with, such as sbx-…-",
    },
  },
};

export const DopplerOptions = Schema.Struct({
  project: Schema.optionalKey(
    AccountPlace.annotate({
      description: "The Doppler project to use. Needed when the account leaves it to each recipe.",
    }),
  ),
  environment: Schema.optionalKey(
    AccountPlace.annotate({
      description:
        "The environment to inherit from, by its slug. Needed when the account leaves it to each recipe.",
    }),
  ),
});
export type DopplerOptions = typeof DopplerOptions.Type;

export const DopplerOutput = Schema.Literals(["token", "project", "config"]);
export type DopplerOutput = typeof DopplerOutput.Type;

const dopplerRecipe: ServiceRecipeDefinition<typeof DopplerOptions, DopplerOutput> = {
  summary: "A branch config per sandbox",
  kind: "secrets",
  description:
    "A Doppler branch config per sandbox in the account's environment, inheriting its secrets, with a read-only service token for it",
  options: DopplerOptions,
  openSettings: {
    project: { option: "project" },
    environment: { option: "environment" },
  },
  outputs: {
    token: { secret: true, description: "A service token that reads the resource's config" },
    project: { secret: false, description: "The account's project" },
    config: { secret: false, description: "The resource's branch config" },
  },
};

export const ServiceRecipes = {
  [Services.Neon]: neonRecipe,
  [Services.PlanetScale]: planetScaleRecipe,
  [Services.Tinybird]: tinybirdRecipe,
  [Services.Infisical]: infisicalRecipe,
  [Services.Supabase]: supabaseRecipe,
  [Services.Upstash]: upstashRecipe,
  [Services.OpenRouter]: openRouterRecipe,
  [Services.Turso]: tursoRecipe,
  [Services.R2]: r2Recipe,
  [Services.D1]: d1Recipe,
  [Services.OpenSearch]: openSearchRecipe,
  [Services.Meilisearch]: meilisearchRecipe,
  [Services.Turbopuffer]: turbopufferRecipe,
  [Services.Doppler]: dopplerRecipe,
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

const SUPABASE_RECIPE_SERVICE = {
  title: Services.Supabase,
  description: supabaseRecipe.description,
};

const SupabaseRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Supabase).annotate({
    description: SUPABASE_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(SupabaseOptions),
}).annotate(SUPABASE_RECIPE_SERVICE);

const UPSTASH_RECIPE_SERVICE = {
  title: Services.Upstash,
  description: upstashRecipe.description,
};

const UpstashRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Upstash).annotate({
    description: UPSTASH_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(UpstashOptions),
}).annotate(UPSTASH_RECIPE_SERVICE);

const OPEN_ROUTER_RECIPE_SERVICE = {
  title: Services.OpenRouter,
  description: openRouterRecipe.description,
};

// Its key's credit limit has no default, so `with` is required.
const OpenRouterRecipeService = Schema.Struct({
  service: Schema.Literal(Services.OpenRouter).annotate({
    description: OPEN_ROUTER_RECIPE_SERVICE.description,
  }),
  with: OpenRouterOptions,
}).annotate(OPEN_ROUTER_RECIPE_SERVICE);

const TURSO_RECIPE_SERVICE = {
  title: Services.Turso,
  description: tursoRecipe.description,
};

const TursoRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Turso).annotate({
    description: TURSO_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(TursoOptions),
}).annotate(TURSO_RECIPE_SERVICE);

const R2_RECIPE_SERVICE = { title: Services.R2, description: r2Recipe.description };

const R2RecipeService = Schema.Struct({
  service: Schema.Literal(Services.R2).annotate({ description: R2_RECIPE_SERVICE.description }),
  with: Schema.optionalKey(R2Options),
}).annotate(R2_RECIPE_SERVICE);

const D1_RECIPE_SERVICE = { title: Services.D1, description: d1Recipe.description };

const D1RecipeService = Schema.Struct({
  service: Schema.Literal(Services.D1).annotate({ description: D1_RECIPE_SERVICE.description }),
  with: Schema.optionalKey(D1Options),
}).annotate(D1_RECIPE_SERVICE);

const OPEN_SEARCH_RECIPE_SERVICE = {
  title: Services.OpenSearch,
  description: openSearchRecipe.description,
};

const OpenSearchRecipeService = Schema.Struct({
  service: Schema.Literal(Services.OpenSearch).annotate({
    description: OPEN_SEARCH_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(OpenSearchOptions),
}).annotate(OPEN_SEARCH_RECIPE_SERVICE);

const MEILISEARCH_RECIPE_SERVICE = {
  title: Services.Meilisearch,
  description: meilisearchRecipe.description,
};

const MeilisearchRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Meilisearch).annotate({
    description: MEILISEARCH_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(MeilisearchOptions),
}).annotate(MEILISEARCH_RECIPE_SERVICE);

const TURBOPUFFER_RECIPE_SERVICE = {
  title: Services.Turbopuffer,
  description: turbopufferRecipe.description,
};

// The namespaces to branch have no default, so `with` is required.
const TurbopufferRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Turbopuffer).annotate({
    description: TURBOPUFFER_RECIPE_SERVICE.description,
  }),
  with: TurbopufferOptions,
}).annotate(TURBOPUFFER_RECIPE_SERVICE);

const DOPPLER_RECIPE_SERVICE = {
  title: Services.Doppler,
  description: dopplerRecipe.description,
};

const DopplerRecipeService = Schema.Struct({
  service: Schema.Literal(Services.Doppler).annotate({
    description: DOPPLER_RECIPE_SERVICE.description,
  }),
  with: Schema.optionalKey(DopplerOptions),
}).annotate(DOPPLER_RECIPE_SERVICE);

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
  SupabaseRecipeService,
  UpstashRecipeService,
  OpenRouterRecipeService,
  TursoRecipeService,
  R2RecipeService,
  D1RecipeService,
  OpenSearchRecipeService,
  MeilisearchRecipeService,
  TurbopufferRecipeService,
  DopplerRecipeService,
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
