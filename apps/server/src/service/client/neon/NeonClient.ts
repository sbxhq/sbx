import * as Neon from "@distilled.cloud/neon";
import {
  type NeonOptions,
  type ServiceAccountSettings,
  ServiceResourceId,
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

/** A Neon account's one setting: the project each sandbox's branch is made in. */
const NeonSettings = Schema.Struct({ project: Schema.String });
type NeonSettings = typeof NeonSettings.Type;

const NeonLocation = Schema.Struct({ projectId: Schema.String, branchId: Schema.String });
type NeonLocation = typeof NeonLocation.Type;

const PROJECT_LIST_LIMIT = 400;

/** A branch sbx made is named after its resource id, which nothing else is called. */
const isNamedBySbx = Schema.is(ServiceResourceId);

const settingsOf = (operation: string, serviceAccountSettings: ServiceAccountSettings) =>
  Schema.decodeUnknownEffect(NeonSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Neon,
        operation,
        "Choose the Neon project sbx makes branches in.",
        "project",
      ),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(NeonLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Neon,
        operation,
        "The resource's recorded location isn't a Neon branch.",
      ),
    ),
  );

/** A branch per sandbox, in the project the account names, with a compute to connect to. */
export const NeonClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Neon, NeonSettings, NeonLocation> => {
  const asServiceCall = serviceCalls(
    Services.Neon,
    Context.make(
      Neon.Credentials,
      Effect.succeed({
        apiKey: configuration.apiKey,
        apiBaseUrl: configuration.baseUrl ?? Neon.DEFAULT_API_BASE_URL,
      }),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  /**
   * A personal key lists projects per organization it belongs to; an organization's key has no
   * user, so its projects are listed without one.
   */
  const projects = Effect.gen(function* () {
    const { organizations } = yield* Neon.getCurrentUserOrganizations({}).pipe(
      Effect.orElseSucceed(() => ({ organizations: [] })),
    );
    if (organizations.length === 0) {
      const { projects: keyProjects } = yield* Neon.listProjects({ limit: PROJECT_LIST_LIMIT });
      return keyProjects;
    }
    const organizationProjects = yield* Effect.forEach(organizations, (organization) =>
      Neon.listProjects({ org_id: organization.id, limit: PROJECT_LIST_LIMIT }),
    );
    return organizationProjects.flatMap((listed) => listed.projects);
  }).pipe(asServiceCall("listProjects"));

  const check = ({ project }: NeonSettings) =>
    Neon.getProject({ project_id: project }).pipe(
      Effect.catchTag("NotFound", () =>
        Effect.fail(
          new ServiceError({
            serviceId: Services.Neon,
            operation: "check",
            failure: "not-found",
            retryable: false,
            message: "The key can't see this Neon project.",
            setting: "project",
          }),
        ),
      ),
      asServiceCall("check"),
      Effect.asVoid,
    );

  const detect = projects.pipe(
    Effect.map((keyProjects) => {
      const [onlyProject] = keyProjects;
      if (keyProjects.length !== 1 || onlyProject === undefined) return {};
      return { project: onlyProject.id };
    }),
  );

  const settingChoices = (setting: string) => {
    if (setting !== "project") return Effect.succeed([]);
    return projects.pipe(
      Effect.map((keyProjects) =>
        keyProjects.map((project) => ({
          value: project.id,
          label: `${project.name} (${project.region_id})`,
        })),
      ),
    );
  };

  const find = Effect.fnUntraced(function* (
    { project }: NeonSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const { branches } = yield* Neon.listProjectBranches({
      project_id: project,
      search: serviceResourceId,
    }).pipe(asServiceCall("find"));
    return Option.fromNullishOr(branches.find((branch) => branch.name === serviceResourceId)).pipe(
      Option.map((branch) => ({ projectId: project, branchId: branch.id })),
    );
  });

  // Without a parent, Neon branches from the project's default branch.
  const create = Effect.fnUntraced(function* (
    { project }: NeonSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const { branch } = yield* Neon.createProjectBranch({
      project_id: project,
      branch: { name: serviceResourceId },
      endpoints: [{ type: "read_write" }],
    }).pipe(asServiceCall("create", CREATE_TIMEOUT));
    return { projectId: project, branchId: branch.id };
  });

  const branchOf = (operation: string, neonLocation: NeonLocation) =>
    Neon.getProjectBranch({
      project_id: neonLocation.projectId,
      branch_id: neonLocation.branchId,
    }).pipe(
      Effect.map(({ branch }) => Option.some(branch)),
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      asServiceCall(operation),
    );

  const status = Effect.fnUntraced(function* (neonLocation: NeonLocation) {
    const branch = yield* branchOf("status", neonLocation);
    if (Option.isNone(branch)) return ResourceStatusAtService.Gone();
    if (branch.value.current_state === "ready" && branch.value.pending_state === undefined) {
      return ResourceStatusAtService.Ready();
    }
    return ResourceStatusAtService.Creating();
  });

  /** The database the options name, or the branch's only one, and the role to connect as. */
  const credentials = Effect.fnUntraced(function* (
    neonLocation: NeonLocation,
    neonOptions: NeonOptions,
  ) {
    const ids = { project_id: neonLocation.projectId, branch_id: neonLocation.branchId };
    const { databases } = yield* Neon.listProjectBranchDatabases(ids).pipe(
      asServiceCall("credentials"),
    );
    let database = databases[0];
    if (neonOptions.database !== undefined) {
      database = databases.find(({ name }) => name === neonOptions.database);
    } else if (databases.length > 1) {
      return yield* ServiceError.refused(
        Services.Neon,
        "credentials",
        `The branch has several databases (${databases.map(({ name }) => name).join(", ")}); name one under with: database.`,
      );
    }
    if (database === undefined) {
      return yield* ServiceError.refused(
        Services.Neon,
        "credentials",
        `The project's default branch has no database named ${neonOptions.database ?? ""}.`,
      );
    }
    const role = neonOptions.role ?? database.owner_name;
    // The pooled endpoint suits an app's queries; replication and session features need the direct one.
    const connectionUri = (pooled: boolean) =>
      Neon.getConnectionURI({
        ...ids,
        database_name: database.name,
        role_name: role,
        pooled,
      }).pipe(
        Effect.map(({ uri }) => uri),
        Effect.catchTag("NotFound", () =>
          Effect.fail(
            ServiceError.refused(
              Services.Neon,
              "credentials",
              `The branch has no role named ${role}.`,
            ),
          ),
        ),
        asServiceCall("credentials"),
      );
    const [uri, directUri] = yield* Effect.all([connectionUri(true), connectionUri(false)], {
      concurrency: 2,
    });
    const parsedUri = new URL(uri);
    return {
      url: Redacted.make(uri),
      directUrl: Redacted.make(directUri),
      host: Redacted.make(parsedUri.hostname),
      database: Redacted.make(database.name),
      user: Redacted.make(role),
      password: Redacted.make(decodeURIComponent(parsedUri.password)),
    };
  });

  const deleteBranch = Effect.fnUntraced(function* (neonLocation: NeonLocation) {
    const branch = yield* branchOf("delete", neonLocation);
    if (Option.isNone(branch)) return;
    if (!isNamedBySbx(branch.value.name)) {
      return yield* ServiceError.refused(
        Services.Neon,
        "delete",
        `sbx didn't make the branch ${branch.value.name}, so it doesn't delete it.`,
      );
    }
    yield* Neon.deleteProjectBranch({
      project_id: neonLocation.projectId,
      branch_id: neonLocation.branchId,
    }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.Neon,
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
