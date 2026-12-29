import * as Doppler from "@distilled.cloud/doppler";
import { type AccountSettings, type ServiceResourceId, Services } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
  takingOverOnFailure,
} from "../ServiceClient.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

/** A Doppler account's settings: the project and the environment each sandbox's config is in. */
const DopplerSettings = Schema.Struct({ project: Schema.String, environment: Schema.String });
type DopplerSettings = typeof DopplerSettings.Type;

const DopplerLocation = Schema.Struct({ project: Schema.String, config: Schema.String });
type DopplerLocation = typeof DopplerLocation.Type;

const PAGE_SIZE = 100;

/** A config's name is its environment's slug and sbx's 31 characters, at most 60 in all. */
const MAX_ENVIRONMENT_SLUG_LENGTH = 29;
const fitsConfigName = (environment: string) => environment.length <= MAX_ENVIRONMENT_SLUG_LENGTH;

/** The one service token sbx keeps on a config; making another removes the rest. */
const TOKEN_NAME = "sbx";

/** A branch config's name starts with its environment's slug and an underscore. */
const configNameOf = (environment: string, serviceResourceId: ServiceResourceId) =>
  `${environment}_sbx_${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (configName: string) => /_sbx_[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(configName);

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(DopplerSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() => {
      let setting = "environment";
      if (serviceAccountSettings["project"] === undefined) setting = "project";
      return ServiceError.refused(
        Services.Doppler,
        operation,
        `Choose the Doppler ${setting} sbx makes configs in.`,
        setting,
      );
    }),
    Effect.filterOrFail(
      ({ environment }) => fitsConfigName(environment),
      () =>
        ServiceError.refused(
          Services.Doppler,
          operation,
          `Choose an environment whose slug has at most ${MAX_ENVIRONMENT_SLUG_LENGTH} characters: a config's name adds sbx's 31, and Doppler takes 60.`,
          "environment",
        ),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(DopplerLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Doppler,
        operation,
        "The resource's recorded location isn't a Doppler config.",
      ),
    ),
  );

/**
 * A branch config per sandbox in the account's environment, which inherits the environment's
 * secrets and can override them, and a read-only service token for that config alone.
 */
export const DopplerClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Doppler, DopplerSettings, DopplerLocation> => {
  const asServiceCall = serviceCalls(
    Services.Doppler,
    Context.make(
      Doppler.Credentials,
      Doppler.check({
        apiKey: configuration.apiKey,
        apiBaseUrl: configuration.baseUrl ?? Doppler.DEFAULT_API_BASE_URL,
      }).pipe(Effect.orDie),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  const projects = Effect.gen(function* () {
    const tokenProjects: Array<Doppler.ListProjectsResponseProjectsItem> = [];
    for (let page = 1; ; page += 1) {
      const pageProjects = yield* Doppler.listProjects({ page, per_page: PAGE_SIZE }).pipe(
        Effect.map((listed) => listed.projects ?? []),
        asServiceCall("listProjects"),
      );
      tokenProjects.push(...pageProjects);
      if (pageProjects.length < PAGE_SIZE) return tokenProjects;
    }
  });

  const environmentsOf = (project: string) =>
    Doppler.listEnvironments({ project }).pipe(
      Effect.map(({ environments }) => environments ?? []),
      asServiceCall("listEnvironments"),
    );

  const check = ({ project, environment }: DopplerSettings) =>
    environmentsOf(project).pipe(
      Effect.flatMap((environments) => {
        if (environments.some(({ id }) => id === environment)) return Effect.void;
        return Effect.fail(
          new ServiceError({
            serviceId: Services.Doppler,
            operation: "check",
            failure: "not-found",
            retryable: false,
            message: "The token can't see this Doppler environment.",
            setting: "environment",
          }),
        );
      }),
    );

  const detect = Effect.gen(function* () {
    const [onlyProject, ...otherProjects] = yield* projects;
    if (onlyProject?.id === undefined || otherProjects.length > 0) return {};
    return { project: onlyProject.id };
  });

  const settingChoices = (setting: string, serviceAccountSettings: AccountSettings) => {
    if (setting === "project") {
      return projects.pipe(
        Effect.map((tokenProjects) =>
          tokenProjects.flatMap(({ id, name }) => {
            if (id === undefined) return [];
            return [{ value: id, label: name ?? id }];
          }),
        ),
      );
    }
    const project = serviceAccountSettings["project"];
    if (setting !== "environment" || project === undefined) return Effect.succeed([]);
    return environmentsOf(project).pipe(
      Effect.map((environments) =>
        environments.flatMap(({ id, name }) => {
          if (id === undefined || !fitsConfigName(id)) return [];
          return [{ value: id, label: name ?? id }];
        }),
      ),
    );
  };

  const configExists = (operation: string, { project, config }: DopplerLocation) =>
    Doppler.getConfig({ project, config }).pipe(
      Effect.as(true),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
      asServiceCall(operation),
    );

  const find = Effect.fnUntraced(function* (
    { project, environment }: DopplerSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { project, config: configNameOf(environment, serviceResourceId) };
    if (yield* configExists("find", location)) return Option.some(location);
    return Option.none();
  });

  const create = Effect.fnUntraced(function* (
    { project, environment }: DopplerSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const config = configNameOf(environment, serviceResourceId);
    yield* Doppler.createConfig({ project, environment, name: config }).pipe(
      asServiceCall("create"),
    );
    return { project, config };
  });

  const status = Effect.fnUntraced(function* (dopplerLocation: DopplerLocation) {
    if (yield* configExists("status", dopplerLocation)) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Gone();
  });

  /** Doppler shows a token only when it makes it, so each call makes one and revokes the others. */
  const credentials = Effect.fnUntraced(function* ({ project, config }: DopplerLocation) {
    const { tokens = [] } = yield* Doppler.serviceTokensList({ project, config }).pipe(
      asServiceCall("credentials"),
    );
    const { token } = yield* Doppler.serviceTokensCreate({
      project,
      config,
      name: TOKEN_NAME,
      access: "read",
    }).pipe(asServiceCall("credentials"));
    if (token?.key === undefined) {
      return yield* ServiceError.refused(
        Services.Doppler,
        "credentials",
        "Doppler made no service token for the config.",
      );
    }
    for (const { name, slug } of tokens) {
      if (name !== TOKEN_NAME || slug === undefined) continue;
      // Doppler answers 400, not 404, for a token that is already gone.
      yield* Doppler.serviceTokensDelete({ project, config, slug }).pipe(
        Effect.catchTags({ NotFound: () => Effect.void, BadRequest: () => Effect.void }),
        asServiceCall("credentials"),
      );
    }
    let key = token.key;
    if (typeof key === "string") key = Redacted.make(key);
    return { token: key, project: Redacted.make(project), config: Redacted.make(config) };
  });

  /** Deleting a config deletes its service tokens with it. */
  const deleteConfig = Effect.fnUntraced(function* ({ project, config }: DopplerLocation) {
    if (!isNamedBySbx(config)) {
      return yield* ServiceError.refused(
        Services.Doppler,
        "delete",
        `sbx didn't make the config ${config}, so it doesn't delete it.`,
      );
    }
    yield* Doppler.deleteConfig({ project, config }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.Doppler,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create: takingOverOnFailure(find, create),
    status,
    credentials,
    delete: deleteConfig,
  };
};
