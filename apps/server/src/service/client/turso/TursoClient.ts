import * as Turso from "@distilled.cloud/turso";
import {
  type AccountSettings,
  type ServiceResourceId,
  Services,
  type TursoOptions,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
  takingOverOnFailure,
} from "../ServiceClient.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

/** A Turso account's settings: the organization and the group each sandbox's database is in. */
const TursoSettings = Schema.Struct({ organization: Schema.String, group: Schema.String });
type TursoSettings = typeof TursoSettings.Type;

const TursoLocation = Schema.Struct({ organization: Schema.String, database: Schema.String });
type TursoLocation = typeof TursoLocation.Type;

/** A database is named `sbx-` and its resource id's random part, which nothing else is called. */
const databaseNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (databaseName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(databaseName);

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(TursoSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() => {
      let setting = "group";
      if (serviceAccountSettings["organization"] === undefined) setting = "organization";
      return ServiceError.refused(
        Services.Turso,
        operation,
        `Choose the Turso ${setting} sbx makes databases in.`,
        setting,
      );
    }),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(TursoLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Turso,
        operation,
        "The resource's recorded location isn't a Turso database.",
      ),
    ),
  );

/** A database per sandbox in the account's group, empty or copied from one of its databases. */
export const TursoClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Turso, TursoSettings, TursoLocation> => {
  const asServiceCall = serviceCalls(
    Services.Turso,
    Context.make(
      Turso.Credentials,
      Effect.succeed({
        apiKey: configuration.apiKey,
        apiBaseUrl: configuration.baseUrl ?? Turso.DEFAULT_API_BASE_URL,
      }),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  const organizations = Turso.Services.turso
    .listOrganizations({})
    .pipe(asServiceCall("listOrganizations"));

  const groupsOf = (organization: string) =>
    Turso.Services.turso.listGroups({ organizationSlug: organization }).pipe(
      Effect.map(({ groups }) => groups ?? []),
      asServiceCall("listGroups"),
    );

  const check = ({ organization, group }: TursoSettings) =>
    groupsOf(organization).pipe(
      Effect.flatMap((groups) => {
        if (groups.some(({ name }) => name === group)) return Effect.void;
        if (groups.length === 0) {
          return Effect.fail(
            ServiceError.refused(
              Services.Turso,
              "check",
              "The organization has no group yet: create one in Turso, then pick it.",
              "group",
            ),
          );
        }
        return Effect.fail(
          new ServiceError({
            serviceId: Services.Turso,
            operation: "check",
            failure: "not-found",
            retryable: false,
            message: "The token can't see this Turso group.",
            setting: "group",
          }),
        );
      }),
    );

  const detect = Effect.gen(function* () {
    const [onlyOrganization, ...otherOrganizations] = yield* organizations;
    if (onlyOrganization?.slug === undefined || otherOrganizations.length > 0) return {};
    const [onlyGroup, ...otherGroups] = yield* groupsOf(onlyOrganization.slug);
    if (onlyGroup?.name === undefined || otherGroups.length > 0) {
      return { organization: onlyOrganization.slug };
    }
    return { organization: onlyOrganization.slug, group: onlyGroup.name };
  });

  const settingChoices = (setting: string, serviceAccountSettings: AccountSettings) => {
    if (setting === "organization") {
      return organizations.pipe(
        Effect.map((tokenOrganizations) =>
          tokenOrganizations.flatMap(({ slug, name }) => {
            if (slug === undefined) return [];
            return [{ value: slug, label: name ?? slug }];
          }),
        ),
      );
    }
    const organization = serviceAccountSettings["organization"];
    if (setting !== "group" || organization === undefined) return Effect.succeed([]);
    return groupsOf(organization).pipe(
      Effect.map((groups) =>
        groups.flatMap(({ name, primary }) => {
          if (name === undefined) return [];
          return [{ value: name, label: `${name} (${primary ?? "no location"})` }];
        }),
      ),
    );
  };

  const databaseOf = (operation: string, { organization, database }: TursoLocation) =>
    Turso.Services.turso
      .getDatabase({ organizationSlug: organization, databaseName: database })
      .pipe(
        Effect.map(({ database: tursoDatabase }) => Option.fromNullishOr(tursoDatabase)),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asServiceCall(operation),
      );

  const find = Effect.fnUntraced(function* (
    { organization }: TursoSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { organization, database: databaseNameOf(serviceResourceId) };
    const database = yield* databaseOf("find", location);
    return Option.map(database, () => location);
  });

  const create = Effect.fnUntraced(function* (
    { organization, group }: TursoSettings,
    serviceResourceId: ServiceResourceId,
    tursoOptions: TursoOptions,
  ) {
    const database = databaseNameOf(serviceResourceId);
    let seed: Turso.Services.turso.CreateDatabaseRequestSeed | undefined;
    if (tursoOptions.from !== undefined) seed = { type: "database", name: tursoOptions.from };
    yield* Turso.Services.turso
      .createDatabase({
        organizationSlug: organization,
        name: database,
        group,
        seed,
      })
      .pipe(asServiceCall("create", CREATE_TIMEOUT));
    return { organization, database };
  });

  const status = Effect.fnUntraced(function* (tursoLocation: TursoLocation) {
    const database = yield* databaseOf("status", tursoLocation);
    if (Option.isNone(database)) return ResourceStatusAtService.Gone();
    if (database.value.Hostname === undefined) return ResourceStatusAtService.Creating();
    return ResourceStatusAtService.Ready();
  });

  const credentials = Effect.fnUntraced(function* (tursoLocation: TursoLocation) {
    const database = yield* databaseOf("credentials", tursoLocation);
    const hostname = Option.flatMapNullishOr(database, ({ Hostname }) => Hostname);
    if (Option.isNone(hostname)) {
      return yield* ServiceError.refused(
        Services.Turso,
        "credentials",
        "Turso answered no hostname for the database.",
      );
    }
    const { jwt } = yield* Turso.Services.turso
      .createDatabaseToken({
        organizationSlug: tursoLocation.organization,
        databaseName: tursoLocation.database,
        authorization: "full-access",
      })
      .pipe(asServiceCall("credentials"));
    if (jwt === undefined) {
      return yield* ServiceError.refused(
        Services.Turso,
        "credentials",
        "Turso made no token for the database.",
      );
    }
    return {
      url: Redacted.make(`libsql://${hostname.value}`),
      authToken: jwt,
    };
  });

  const deleteDatabase = Effect.fnUntraced(function* (tursoLocation: TursoLocation) {
    if (!isNamedBySbx(tursoLocation.database)) {
      return yield* ServiceError.refused(
        Services.Turso,
        "delete",
        `sbx didn't make the database ${tursoLocation.database}, so it doesn't delete it.`,
      );
    }
    yield* Turso.Services.turso
      .deleteDatabase({
        organizationSlug: tursoLocation.organization,
        databaseName: tursoLocation.database,
      })
      .pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        asServiceCall("delete"),
      );
  });

  return {
    serviceId: Services.Turso,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create: takingOverOnFailure(find, create),
    status,
    credentials,
    delete: deleteDatabase,
  };
};
