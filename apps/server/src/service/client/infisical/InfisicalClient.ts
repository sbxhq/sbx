import * as Infisical from "@distilled.cloud/infisical";
import {
  type InfisicalOptions,
  KEY_PART_SEPARATOR,
  type ServiceAccountSettings,
  type ServiceResourceId,
  Services,
} from "@sbx/contract";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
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

/** Infisical Cloud's regions; the account's `region` is one of these or a self-hosted URL. */
export const INFISICAL_REGIONS = [
  { value: "https://us.infisical.com", label: "US" },
  { value: "https://eu.infisical.com", label: "EU" },
] as const;

const InfisicalSettings = Schema.Struct({
  region: Schema.String,
  project: Schema.String,
  environment: Schema.String,
});
type InfisicalSettings = typeof InfisicalSettings.Type;

/**
 * A resource is a project of its own, copied from the account's project and environment. The
 * account's one identity for sandboxes is a member of it, and a client secret of that identity whose
 * description is the project's id is the resource's own.
 */
const SharedIdentityLocation = Schema.Struct({
  url: Schema.String,
  sourceProjectId: Schema.String,
  environment: Schema.String,
  projectId: Schema.String,
  sharedIdentityId: Schema.String,
});

/** Recorded before the identity was shared: the project has a machine identity only it has. */
const OwnIdentityLocation = Schema.Struct({
  url: Schema.String,
  sourceProjectId: Schema.String,
  environment: Schema.String,
  projectId: Schema.String,
  identityId: Schema.String,
});

const InfisicalLocation = Schema.Union([SharedIdentityLocation, OwnIdentityLocation]);
type InfisicalLocation = typeof InfisicalLocation.Type;

const isSharedIdentityLocation = Schema.is(SharedIdentityLocation);

/** A project's slug: `sbx-` and the resource id's random part, which nothing else is called. */
const projectSlugOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (projectSlug: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(projectSlug);

/** Infisical takes at most this many secrets in one batch. */
const SECRET_BATCH_SIZE = 100;

/** sbx logs in again this long before a token expires, so none expires during a call. */
const TOKEN_EXPIRY_MARGIN_MILLISECONDS = 60_000;

/** distilled answers a sensitive member as `Redacted`, though its type allows the plain string. */
const plainOf = (sensitiveValue: string | Redacted.Redacted) => {
  if (Redacted.isRedacted(sensitiveValue)) return Redacted.value(sensitiveValue);
  return sensitiveValue;
};

/** `/a/b` and its ancestors, parents first: `/a`, `/a/b`. */
const folderPathsOf = (secretPath: string) => {
  const names = secretPath.split("/").filter((name) => name !== "");
  return names.map((_, index) => `/${names.slice(0, index + 1).join("/")}`);
};

const parentAndName = (folderPath: string) => {
  const lastSlash = folderPath.lastIndexOf("/");
  return { parent: folderPath.slice(0, lastSlash) || "/", name: folderPath.slice(lastSlash + 1) };
};

const mayNotManageIdentities = (operation: string) =>
  ServiceError.refused(
    Services.Infisical,
    operation,
    "The account's identity may not manage machine identities: give it the organization's Admin role.",
  );

const settingsOf = (operation: string, serviceAccountSettings: ServiceAccountSettings) =>
  Schema.decodeUnknownEffect(InfisicalSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Infisical,
        operation,
        "Choose the Infisical project and environment sandboxes copy their secrets from.",
        "project",
      ),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(InfisicalLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Infisical,
        operation,
        "The resource's recorded location isn't an Infisical project.",
      ),
    ),
  );

/**
 * A project per sandbox, made by a machine identity of the account's that may create projects and
 * machine identities and reads the source project; its key is that identity's Universal Auth client
 * id and secret. Every sandbox's project shares one identity, with a client secret per sandbox.
 */
export const InfisicalClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Infisical, InfisicalSettings, InfisicalLocation> => {
  const [clientId = "", clientSecret = ""] = Redacted.value(configuration.apiKey).split(
    KEY_PART_SEPARATOR,
  );
  const asServiceCall = serviceCalls(
    Services.Infisical,
    Context.make(HttpClient.HttpClient, configuration.httpClient),
    configuration.callGuards,
  );

  const accessTokens = new Map<string, { accessToken: string; expiresAt: number }>();

  /** Logs in to the Infisical at `url` once per token, which every later call reuses. */
  const accessTokenFor = Effect.fnUntraced(function* (url: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = accessTokens.get(url);
    if (cached !== undefined && cached.expiresAt > now) return cached.accessToken;
    const login = yield* Infisical.loginWithUniversalAuth({ clientId, clientSecret }).pipe(
      Effect.provideService(Infisical.Credentials, Effect.succeed({ apiBaseUrl: url })),
      asServiceCall("login"),
    );
    const accessToken = plainOf(login.accessToken);
    accessTokens.set(url, {
      accessToken,
      expiresAt: now + login.expiresIn * 1000 - TOKEN_EXPIRY_MARGIN_MILLISECONDS,
    });
    return accessToken;
  });

  /** The login stays outside the call, so the two never wait on each other's circuit probe. */
  const signedIn =
    (url: string, operation: string, timeout?: Parameters<typeof asServiceCall>[1]) =>
    <A, E extends Cause.YieldableError>(
      call: Effect.Effect<A, E, Infisical.Credentials | HttpClient.HttpClient>,
    ) =>
      Effect.flatMap(accessTokenFor(url), (accessToken) =>
        call.pipe(
          Effect.provideService(
            Infisical.Credentials,
            Effect.succeed({ apiKey: Redacted.make(accessToken), apiBaseUrl: url }),
          ),
          asServiceCall(operation, timeout),
        ),
      );

  /** The projects sandboxes can copy from: every project the identity sees but sbx's own. */
  const sourceProjects = (url: string) =>
    Infisical.listProjects({ type: "secret-manager" }).pipe(
      Effect.map(({ projects }) => projects.filter(({ slug }) => !isNamedBySbx(slug))),
      signedIn(url, "listProjects"),
    );

  const check = ({ region, project, environment }: InfisicalSettings) =>
    Infisical.getEnvironmentBySlug({ projectId: project, envSlug: environment }).pipe(
      Effect.catchTag("NotFound", () =>
        Effect.fail(
          new ServiceError({
            serviceId: Services.Infisical,
            operation: "check",
            failure: "not-found",
            retryable: false,
            message: `The identity can't see the environment ${environment} of this project.`,
            setting: "environment",
          }),
        ),
      ),
      signedIn(region, "check"),
      Effect.asVoid,
    );

  /** The first region that takes the key, and the project and environment when there is one. */
  const detect = Effect.gen(function* () {
    const region = yield* Effect.findFirst(INFISICAL_REGIONS, ({ value }) =>
      accessTokenFor(value).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
    if (Option.isNone(region)) return {};
    const url = region.value.value;
    const projects = yield* sourceProjects(url);
    const [onlyProject] = projects;
    if (projects.length !== 1 || onlyProject === undefined) return { region: url };
    const [onlyEnvironment] = onlyProject.environments;
    if (onlyProject.environments.length !== 1 || onlyEnvironment === undefined) {
      return { region: url, project: onlyProject.id };
    }
    return { region: url, project: onlyProject.id, environment: onlyEnvironment.slug };
  });

  const settingChoices = Effect.fnUntraced(function* (
    setting: string,
    serviceAccountSettings: ServiceAccountSettings,
  ) {
    const url = serviceAccountSettings["region"];
    if (url === undefined) return [];
    const projects = yield* sourceProjects(url);
    if (setting === "project") {
      return projects.map((project) => ({ value: project.id, label: project.name }));
    }
    if (setting !== "environment") return [];
    const chosenProject = projects.find(({ id }) => id === serviceAccountSettings["project"]);
    return (chosenProject?.environments ?? []).map((environment) => ({
      value: environment.slug,
      label: environment.name,
    }));
  });

  const projectBySlug = (url: string, projectSlug: string, operation: string) =>
    Infisical.getProjectBySlug({ slug: projectSlug }).pipe(
      Effect.asSome,
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      signedIn(url, operation),
    );

  const sharedIdentityName = `sbx-sandboxes-${clientId}`;

  const sharedIdentities = (url: string, organizationId: string, operation: string) =>
    Infisical.listOrgIdentityMemberships({
      orgId: organizationId,
      search: sharedIdentityName,
      limit: 100,
    }).pipe(
      Effect.map(({ identityMemberships }) =>
        identityMemberships
          .filter(({ identity }) => identity.name === sharedIdentityName)
          .toSorted(
            (left, right) =>
              left.createdAt.localeCompare(right.createdAt) ||
              left.identityId.localeCompare(right.identityId),
          ),
      ),
      signedIn(url, operation),
    );

  /**
   * The account's one identity for sandboxes, made when there is none. Two creates at once each
   * make one; both keep the earliest, and the other deletes its own.
   */
  const sharedIdentityIn = Effect.fnUntraced(function* (url: string, organizationId: string) {
    const [existingIdentity] = yield* sharedIdentities(url, organizationId, "create");
    if (existingIdentity !== undefined) return existingIdentity.identityId;
    const { identity: madeIdentity } = yield* Infisical.createMachineIdentity({
      name: sharedIdentityName,
      organizationId,
      role: "no-access",
    }).pipe(
      Effect.catchTag("Forbidden", () => Effect.fail(mayNotManageIdentities("create"))),
      signedIn(url, "create"),
    );
    const [earliestIdentity] = yield* sharedIdentities(url, organizationId, "create");
    if (earliestIdentity === undefined || earliestIdentity.identityId === madeIdentity.id) {
      return madeIdentity.id;
    }
    yield* Infisical.deleteMachineIdentity({ identityId: madeIdentity.id }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      signedIn(url, "create"),
    );
    return earliestIdentity.identityId;
  });

  const isProjectMember = (url: string, projectId: string, identityId: string, operation: string) =>
    Infisical.getProjectIdentityMembership({ projectId, identityId }).pipe(
      Effect.as(true),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
      signedIn(url, operation),
    );

  const find = Effect.fnUntraced(function* (
    { region, project }: InfisicalSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const madeProject = yield* projectBySlug(region, projectSlugOf(serviceResourceId), "find");
    if (Option.isNone(madeProject)) return Option.none();
    const [environment] = madeProject.value.environments;
    const [sharedIdentity] = yield* sharedIdentities(region, madeProject.value.orgId, "find");
    if (environment === undefined || sharedIdentity === undefined) return Option.none();
    const projectId = madeProject.value.id;
    const sharedIdentityId = sharedIdentity.identityId;
    if (!(yield* isProjectMember(region, projectId, sharedIdentityId, "find")))
      return Option.none();
    return Option.some<InfisicalLocation>({
      url: region,
      sourceProjectId: project,
      environment: environment.slug,
      projectId,
      sharedIdentityId,
    });
  });

  /**
   * Makes what is still missing of the project, its environment, the shared identity, its Universal
   * Auth and its membership of the project.
   */
  const create = Effect.fnUntraced(function* (
    { region, project, environment: accountEnvironment }: InfisicalSettings,
    serviceResourceId: ServiceResourceId,
    infisicalOptions: InfisicalOptions,
  ) {
    const environment = infisicalOptions.from ?? accountEnvironment;
    yield* Infisical.getEnvironmentBySlug({ projectId: project, envSlug: environment }).pipe(
      Effect.catchTag("NotFound", () =>
        Effect.fail(
          ServiceError.refused(
            Services.Infisical,
            "create",
            `The account's project has no environment ${environment} to copy from.`,
          ),
        ),
      ),
      signedIn(region, "create"),
    );
    const projectSlug = projectSlugOf(serviceResourceId);
    const existingProject = yield* projectBySlug(region, projectSlug, "create");
    let madeProject = Option.getOrUndefined(existingProject);
    if (madeProject === undefined) {
      const { project: createdProject } = yield* Infisical.createProject({
        projectName: projectSlug,
        slug: projectSlug,
        type: "secret-manager",
        shouldCreateDefaultEnvs: false,
      }).pipe(
        Effect.catchTag("Forbidden", () =>
          Effect.fail(
            ServiceError.refused(
              Services.Infisical,
              "create",
              "The account's identity may not create projects: give it an organization role that can.",
            ),
          ),
        ),
        signedIn(region, "create", CREATE_TIMEOUT),
      );
      madeProject = createdProject;
    }
    const projectId = madeProject.id;
    if (!madeProject.environments.some(({ slug }) => slug === environment)) {
      yield* Infisical.createEnvironment({ projectId, name: environment, slug: environment }).pipe(
        signedIn(region, "create"),
      );
    }
    const sharedIdentityId = yield* sharedIdentityIn(region, madeProject.orgId);
    yield* Infisical.getUniversalAuth({ identityId: sharedIdentityId }).pipe(
      Effect.asVoid,
      Effect.catchTag("NotFound", () =>
        Infisical.attachUniversalAuth({ identityId: sharedIdentityId }).pipe(
          Effect.asVoid,
          Effect.catchTag("Forbidden", () => Effect.fail(mayNotManageIdentities("create"))),
        ),
      ),
      signedIn(region, "create"),
    );
    if (!(yield* isProjectMember(region, projectId, sharedIdentityId, "create"))) {
      yield* Infisical.createProjectIdentityMembership({
        projectId,
        identityId: sharedIdentityId,
        role: "member",
      }).pipe(signedIn(region, "create"));
    }
    return { url: region, sourceProjectId: project, environment, projectId, sharedIdentityId };
  });

  const projectOf = (infisicalLocation: InfisicalLocation, operation: string) =>
    Infisical.getProject({ projectId: infisicalLocation.projectId }).pipe(
      Effect.map(({ project }) => Option.fromNullishOr(project)),
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      signedIn(infisicalLocation.url, operation),
    );

  const secretsIn = (url: string, projectId: string, environment: string, viewValues: boolean) =>
    Infisical.listSecretsV4({
      projectId,
      environment,
      secretPath: "/",
      recursive: true,
      viewSecretValue: viewValues,
      expandSecretReferences: false,
      includeImports: false,
      includePersonalOverrides: false,
    }).pipe(
      Effect.map(({ secrets }) =>
        secrets
          .filter(({ type }) => type === "shared")
          .map((secret) => ({
            secretPath: secret.secretPath ?? "/",
            secretKey: plainOf(secret.secretKey),
            secretValue: plainOf(secret.secretValue),
            secretComment: secret.secretComment,
            skipMultilineEncoding: secret.skipMultilineEncoding,
          })),
      ),
      signedIn(url, "status"),
    );

  /**
   * Copies what the project still lacks from the source: folders, then secrets in batches, never
   * replacing a key already there, so an interrupted copy resumes and a value the app wrote stays.
   */
  const status = Effect.fnUntraced(function* (infisicalLocation: InfisicalLocation) {
    const { url, sourceProjectId, environment, projectId } = infisicalLocation;
    const madeProject = yield* projectOf(infisicalLocation, "status");
    if (Option.isNone(madeProject)) return ResourceStatusAtService.Gone();
    const sourceSecrets = yield* secretsIn(url, sourceProjectId, environment, true);
    const copiedSecrets = yield* secretsIn(url, projectId, environment, false);
    const copiedKeys = new Set(
      copiedSecrets.map(({ secretPath, secretKey }) => `${secretPath}\n${secretKey}`),
    );
    const missingSecrets = sourceSecrets.filter(
      ({ secretPath, secretKey }) => !copiedKeys.has(`${secretPath}\n${secretKey}`),
    );
    const secretPaths = [...new Set(missingSecrets.map(({ secretPath }) => secretPath))];
    const folderPaths = [...new Set(secretPaths.flatMap(folderPathsOf))].toSorted(
      (left, right) => left.split("/").length - right.split("/").length,
    );
    for (const folderPath of folderPaths) {
      const { parent, name } = parentAndName(folderPath);
      const { folders } = yield* Infisical.listSecretFolders({
        projectId,
        environment,
        path: parent,
      }).pipe(signedIn(url, "status"));
      if (folders.some((folder) => folder.name === name)) continue;
      yield* Infisical.createSecretFolder({ projectId, environment, path: parent, name }).pipe(
        signedIn(url, "status"),
      );
    }
    for (const secretPath of secretPaths) {
      const pathSecrets = missingSecrets.filter((secret) => secret.secretPath === secretPath);
      for (let start = 0; start < pathSecrets.length; start += SECRET_BATCH_SIZE) {
        yield* Infisical.createManySecretsV4({
          projectId,
          environment,
          secretPath,
          secrets: pathSecrets
            .slice(start, start + SECRET_BATCH_SIZE)
            .map(({ secretKey, secretValue, secretComment, skipMultilineEncoding }) => ({
              secretKey,
              secretValue,
              secretComment,
              skipMultilineEncoding,
            })),
        }).pipe(signedIn(url, "status"));
      }
    }
    return ResourceStatusAtService.Ready();
  });

  /**
   * The resource's client secrets: on the shared identity, those described by its project's id; on
   * an identity of its own, all of them.
   */
  const clientSecretsOf = (infisicalLocation: InfisicalLocation, operation: string) => {
    if (isSharedIdentityLocation(infisicalLocation)) {
      const { url, sharedIdentityId, projectId } = infisicalLocation;
      return Infisical.listUniversalAuthClientSecrets({ identityId: sharedIdentityId }).pipe(
        Effect.map(({ clientSecretData }) =>
          clientSecretData.filter(({ description }) => description === projectId),
        ),
        Effect.catchTag("NotFound", () => Effect.succeed([])),
        signedIn(url, operation),
      );
    }
    return Infisical.listUniversalAuthClientSecrets({
      identityId: infisicalLocation.identityId,
    }).pipe(
      Effect.map(({ clientSecretData }) => clientSecretData),
      signedIn(infisicalLocation.url, operation),
    );
  };

  const identityIdOf = (infisicalLocation: InfisicalLocation) => {
    if (isSharedIdentityLocation(infisicalLocation)) return infisicalLocation.sharedIdentityId;
    return infisicalLocation.identityId;
  };

  const clientSecretDescriptionOf = (infisicalLocation: InfisicalLocation) => {
    if (isSharedIdentityLocation(infisicalLocation)) return infisicalLocation.projectId;
    return "sbx";
  };

  const revokeClientSecrets = Effect.fnUntraced(function* (
    infisicalLocation: InfisicalLocation,
    operation: string,
  ) {
    const identityId = identityIdOf(infisicalLocation);
    const clientSecrets = yield* clientSecretsOf(infisicalLocation, operation);
    yield* Effect.forEach(
      clientSecrets.filter(({ isClientSecretRevoked }) => isClientSecretRevoked !== true),
      ({ id }) =>
        Infisical.revokeUniversalAuthClientSecret({ identityId, clientSecretId: id }).pipe(
          Effect.catchTag("NotFound", () => Effect.void),
          signedIn(infisicalLocation.url, operation),
        ),
      { discard: true },
    );
  });

  /** Revokes the resource's client secrets and makes one, so a replay replaces one it lost. */
  const credentials = Effect.fnUntraced(function* (infisicalLocation: InfisicalLocation) {
    const { url, projectId } = infisicalLocation;
    const identityId = identityIdOf(infisicalLocation);
    const { identityUniversalAuth } = yield* Infisical.getUniversalAuth({ identityId }).pipe(
      signedIn(url, "credentials"),
    );
    yield* revokeClientSecrets(infisicalLocation, "credentials");
    const madeSecret = yield* Infisical.createUniversalAuthClientSecret({
      identityId,
      description: clientSecretDescriptionOf(infisicalLocation),
    }).pipe(
      Effect.catchTag("Forbidden", () => Effect.fail(mayNotManageIdentities("credentials"))),
      signedIn(url, "credentials"),
    );
    return {
      url: Redacted.make(url),
      projectId: Redacted.make(projectId),
      environment: Redacted.make(infisicalLocation.environment),
      clientId: Redacted.make(identityUniversalAuth.clientId),
      clientSecret: Redacted.make(plainOf(madeSecret.clientSecret)),
    };
  });

  /**
   * Revokes the resource's client secrets, or deletes its own identity, then hard-deletes the
   * project, which ends the shared identity's membership of it; refuses a project sbx didn't name.
   */
  const deleteProject = Effect.fnUntraced(function* (infisicalLocation: InfisicalLocation) {
    const { url, projectId } = infisicalLocation;
    const madeProject = yield* projectOf(infisicalLocation, "delete");
    if (Option.isSome(madeProject) && !isNamedBySbx(madeProject.value.slug)) {
      return yield* ServiceError.refused(
        Services.Infisical,
        "delete",
        `sbx didn't make the project ${madeProject.value.slug}, so it doesn't delete it.`,
      );
    }
    if (isSharedIdentityLocation(infisicalLocation)) {
      yield* revokeClientSecrets(infisicalLocation, "delete");
    }
    if (Option.isNone(madeProject)) return;
    if (!isSharedIdentityLocation(infisicalLocation)) {
      yield* Infisical.deleteProjectMachineIdentity({
        projectId,
        identityId: infisicalLocation.identityId,
      }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        signedIn(url, "delete"),
      );
    }
    yield* Infisical.deleteProject({ projectId, hardDelete: true }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      signedIn(url, "delete"),
    );
  });

  return {
    serviceId: Services.Infisical,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create,
    status,
    credentials,
    delete: deleteProject,
  };
};
