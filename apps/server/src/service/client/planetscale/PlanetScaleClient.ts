import * as PlanetScale from "@distilled.cloud/planetscale";
import {
  KEY_PART_SEPARATOR,
  type PlanetScaleOptions,
  type AccountSettings,
  type ServiceResourceId,
  Services,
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
} from "../ServiceClient.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

const PlanetScaleLocation = Schema.Struct({
  organization: Schema.String,
  database: Schema.String,
  branch: Schema.String,
});
type PlanetScaleLocation = typeof PlanetScaleLocation.Type;

type PlanetScaleSettings = { readonly organization: string; readonly database: string };

const PAGE_SIZE = 100;

/**
 * A branch name in PlanetScale's rules (lowercase letters, digits and dashes, no `_`): `sbx-` and
 * the resource id's random part, which is lowercase base32 already.
 */
const branchNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

/** Only a branch named like `branchNameOf` is one sbx made. */
const isNamedBySbx = (branchName: string) => /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(branchName);

const settingOf = (operation: string, serviceAccountSettings: AccountSettings, setting: string) => {
  const value = serviceAccountSettings[setting];
  if (value === undefined || value === "") {
    return Effect.fail(
      ServiceError.refused(
        Services.PlanetScale,
        operation,
        `Choose the PlanetScale ${setting} first.`,
        setting,
      ),
    );
  }
  return Effect.succeed(value);
};

const settingsOf = Effect.fnUntraced(function* (
  operation: string,
  serviceAccountSettings: AccountSettings,
) {
  const organization = yield* settingOf(operation, serviceAccountSettings, "organization");
  const database = yield* settingOf(operation, serviceAccountSettings, "database");
  return { organization, database };
});

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(PlanetScaleLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.PlanetScale,
        operation,
        "The resource's recorded location isn't a PlanetScale branch.",
      ),
    ),
  );

/**
 * A branch per sandbox, in the database the account names. Its key is a service token in two
 * parts, the token's id and the token. A branch is made asynchronously (`ready` once it can be
 * used), and its credentials are a password (MySQL) or a role (Postgres) made for it, shown once.
 */
export const PlanetScaleClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.PlanetScale, PlanetScaleSettings, PlanetScaleLocation> => {
  const [tokenId = "", token = ""] = Redacted.value(configuration.apiKey).split(KEY_PART_SEPARATOR);
  // The SDK's credentials name an organization; every call here names its own.
  const asServiceCall = serviceCalls(
    Services.PlanetScale,
    Context.make(
      PlanetScale.Credentials,
      Effect.succeed({
        tokenId: Redacted.make(tokenId),
        token: Redacted.make(token),
        organization: "",
        apiBaseUrl: configuration.baseUrl ?? PlanetScale.DEFAULT_API_BASE_URL,
      }),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  const organizations = PlanetScale.listOrganizations({ per_page: PAGE_SIZE }).pipe(
    Effect.map(({ data: planetScaleOrganizations }) => planetScaleOrganizations),
    asServiceCall("listOrganizations"),
  );

  const databasesOf = (organization: string) =>
    PlanetScale.listDatabases({ organization, per_page: PAGE_SIZE }).pipe(
      Effect.map(({ data: databases }) => databases),
      asServiceCall("listDatabases"),
    );

  const check = Effect.fnUntraced(function* ({ organization, database }: PlanetScaleSettings) {
    yield* PlanetScale.getDatabase({ organization, database }).pipe(
      Effect.catchTag("NotFound", () =>
        Effect.fail(
          ServiceError.refused(
            Services.PlanetScale,
            "check",
            `The token can't see a database named ${database}.`,
            "database",
          ),
        ),
      ),
      asServiceCall("check"),
    );
  });

  /** The only organization the token sees, and its only database. */
  const detect = Effect.gen(function* () {
    const [onlyOrganization, ...otherOrganizations] = yield* organizations;
    if (onlyOrganization === undefined || otherOrganizations.length > 0) return {};
    const [onlyDatabase, ...otherDatabases] = yield* databasesOf(onlyOrganization.name);
    if (onlyDatabase === undefined || otherDatabases.length > 0) {
      return { organization: onlyOrganization.name };
    }
    return { organization: onlyOrganization.name, database: onlyDatabase.name };
  });

  const settingChoices = Effect.fnUntraced(function* (
    setting: string,
    serviceAccountSettings: AccountSettings,
  ) {
    if (setting === "organization") {
      return (yield* organizations).map(({ name }) => ({ value: name, label: name }));
    }
    if (setting !== "database") return [];
    const organization = yield* settingOf("settingChoices", serviceAccountSettings, "organization");
    return (yield* databasesOf(organization)).map((database) => ({
      value: database.name,
      label: `${database.name} (${database.kind}, ${database.region.display_name})`,
    }));
  });

  const branchOf = (operation: string, planetScaleLocation: PlanetScaleLocation) =>
    PlanetScale.getBranch(planetScaleLocation).pipe(
      Effect.asSome,
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      asServiceCall(operation),
    );

  const find = Effect.fnUntraced(function* (
    { organization, database }: PlanetScaleSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { organization, database, branch: branchNameOf(serviceResourceId) };
    const branch = yield* branchOf("find", location);
    return Option.map(branch, () => location);
  });

  const create = Effect.fnUntraced(function* (
    { organization, database }: PlanetScaleSettings,
    serviceResourceId: ServiceResourceId,
    planetScaleOptions: PlanetScaleOptions,
  ) {
    const name = branchNameOf(serviceResourceId);
    // Without a parent, PlanetScale branches from the database's default branch.
    yield* PlanetScale.createBranch({
      organization,
      database,
      name,
      parent_branch: planetScaleOptions.parent,
    }).pipe(asServiceCall("create", CREATE_TIMEOUT));
    return { organization, database, branch: name };
  });

  const status = Effect.fnUntraced(function* (planetScaleLocation: PlanetScaleLocation) {
    const branch = yield* branchOf("status", planetScaleLocation);
    if (Option.isNone(branch)) return ResourceStatusAtService.Gone();
    if (branch.value.ready) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Creating();
  });

  /**
   * A password (MySQL) or role (Postgres) named after the branch, made again each time: its
   * secret is shown only when it is made, so one an interrupted step made and lost is replaced.
   * The Postgres URL uses `sslmode=require`: libpq refuses `verify-full` without a root
   * certificate file, and node-postgres reads `sslrootcert=system` as a file name.
   */
  const credentials = Effect.fnUntraced(function* ({
    organization,
    database,
    branch,
  }: PlanetScaleLocation) {
    const { kind } = yield* PlanetScale.getDatabase({ organization, database }).pipe(
      asServiceCall("credentials"),
    );
    if (kind === "postgresql") {
      const { data: roles } = yield* PlanetScale.listRoles({
        organization,
        database,
        branch,
        per_page: PAGE_SIZE,
      }).pipe(asServiceCall("credentials"));
      for (const role of roles.filter(({ name }) => name === branch)) {
        yield* PlanetScale.deleteRole({ organization, database, branch, id: role.id }).pipe(
          asServiceCall("credentials"),
        );
      }
      const role = yield* PlanetScale.createRole({
        organization,
        database,
        branch,
        name: branch,
      }).pipe(asServiceCall("credentials"));
      if (role.password === null) {
        return yield* ServiceError.refused(
          Services.PlanetScale,
          "credentials",
          "PlanetScale made the role without a password.",
        );
      }
      const password = Redacted.value(role.password);
      return {
        url: Redacted.make(
          `postgresql://${encodeURIComponent(role.username)}:${encodeURIComponent(password)}@${role.access_host_url}:5432/${role.database_name}?sslmode=require`,
        ),
        host: Redacted.make(role.access_host_url),
        database: Redacted.make(role.database_name),
        username: Redacted.make(role.username),
        password: Redacted.make(password),
      };
    }
    const { data: passwords } = yield* PlanetScale.listPasswords({
      organization,
      database,
      branch,
      per_page: PAGE_SIZE,
    }).pipe(asServiceCall("credentials"));
    for (const existing of passwords.filter(({ name }) => name === branch)) {
      yield* PlanetScale.deletePassword({ organization, database, branch, id: existing.id }).pipe(
        asServiceCall("credentials"),
      );
    }
    const created = yield* PlanetScale.createPassword({
      organization,
      database,
      branch,
      name: branch,
      role: "admin",
    }).pipe(asServiceCall("credentials"));
    const password = Redacted.value(created.plain_text);
    return {
      url: Redacted.make(
        `mysql://${encodeURIComponent(created.username)}:${encodeURIComponent(password)}@${created.access_host_url}/${database}?ssl={"rejectUnauthorized":true}`,
      ),
      host: Redacted.make(created.access_host_url),
      database: Redacted.make(database),
      username: Redacted.make(created.username),
      password: Redacted.make(password),
    };
  });

  const deleteBranch = Effect.fnUntraced(function* (planetScaleLocation: PlanetScaleLocation) {
    if (!isNamedBySbx(planetScaleLocation.branch)) {
      return yield* ServiceError.refused(
        Services.PlanetScale,
        "delete",
        `sbx didn't make the branch ${planetScaleLocation.branch}, so it doesn't delete it.`,
      );
    }
    yield* PlanetScale.deleteBranch(planetScaleLocation).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.PlanetScale,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create,
    status,
    credentials,
    delete: deleteBranch,
  };
};
