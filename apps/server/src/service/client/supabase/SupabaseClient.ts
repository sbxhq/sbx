import * as Supabase from "@distilled.cloud/supabase";
import {
  type AccountSettings,
  type ServiceResourceId,
  Services,
  type SupabaseOptions,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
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

/** A Supabase account's one setting: the project each sandbox's preview branch is made of. */
const SupabaseSettings = Schema.Struct({ project: Schema.String });
type SupabaseSettings = typeof SupabaseSettings.Type;

/** The parent project, the branch's name in it, and the ref of the project the branch runs as. */
const SupabaseLocation = Schema.Struct({
  projectRef: Schema.String,
  branchName: Schema.String,
  branchRef: Schema.String,
});
type SupabaseLocation = typeof SupabaseLocation.Type;

// Supavisor's shared pooler answers over IPv4, unlike the branch's own database host; its session
// mode suits migrations as well as an app's queries.
const SHARED_POOLER_SUFFIX = ".pooler.supabase.com";
const SESSION_PORT = 5432;

/** A branch is named `sbx-` and its resource id's random part, which nothing else is called. */
const branchNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (branchName: string) => /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(branchName);

const textOf = (sensitive: string | Redacted.Redacted) => {
  if (Redacted.isRedacted(sensitive)) return Redacted.value(sensitive);
  return sensitive;
};

const missing = (what: string) =>
  ServiceError.refused(
    Services.Supabase,
    "credentials",
    `Supabase answered no ${what} for the branch.`,
  );

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(SupabaseSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Supabase,
        operation,
        "Choose the Supabase project sbx makes preview branches of.",
        "project",
      ),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(SupabaseLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Supabase,
        operation,
        "The resource's recorded location isn't a Supabase branch.",
      ),
    ),
  );

/** A preview branch per sandbox, of the project the account names, with its own keys. */
export const SupabaseClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Supabase, SupabaseSettings, SupabaseLocation> => {
  const asServiceCall = serviceCalls(
    Services.Supabase,
    Context.make(
      Supabase.Credentials,
      Effect.succeed({
        accessToken: configuration.apiKey,
        apiBaseUrl: configuration.baseUrl ?? Supabase.DEFAULT_API_BASE_URL,
      }),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  const projects = Supabase.v1ListAllProjects({}).pipe(asServiceCall("listProjects"));

  // Listing branches fails on a project the token can't manage, so it checks both.
  const check = ({ project }: SupabaseSettings) =>
    Supabase.v1ListAllBranches({ ref: project }).pipe(
      Effect.catchTag("NotFound", () =>
        Effect.fail(
          new ServiceError({
            serviceId: Services.Supabase,
            operation: "check",
            failure: "not-found",
            retryable: false,
            message: "The token can't see this Supabase project.",
            setting: "project",
          }),
        ),
      ),
      asServiceCall("check"),
      Effect.asVoid,
    );

  const detect = projects.pipe(
    Effect.map((tokenProjects) => {
      const [onlyProject] = tokenProjects;
      if (tokenProjects.length !== 1 || onlyProject === undefined) return {};
      return { project: onlyProject.ref };
    }),
  );

  const settingChoices = (setting: string) => {
    if (setting !== "project") return Effect.succeed([]);
    return projects.pipe(
      Effect.map((tokenProjects) =>
        tokenProjects.map((project) => ({
          value: project.ref,
          label: `${project.name} (${project.region})`,
        })),
      ),
    );
  };

  const find = Effect.fnUntraced(function* (
    { project }: SupabaseSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const branches = yield* Supabase.v1ListAllBranches({ ref: project }).pipe(
      asServiceCall("find"),
    );
    return Option.fromNullishOr(
      branches.find((branch) => branch.name === branchNameOf(serviceResourceId)),
    ).pipe(
      Option.map((branch) => ({
        projectRef: project,
        branchName: branch.name,
        branchRef: branch.project_ref,
      })),
    );
  });

  const create = Effect.fnUntraced(function* (
    { project }: SupabaseSettings,
    serviceResourceId: ServiceResourceId,
    supabaseOptions: SupabaseOptions,
  ) {
    const branch = yield* Supabase.v1CreateABranch({
      ref: project,
      branch_name: branchNameOf(serviceResourceId),
      persistent: false,
      with_data: supabaseOptions.data === "copy",
    }).pipe(
      // Checked live on 2026-12-21: a free organization's project answers 402.
      Effect.catchIf(
        (error) => Predicate.isTagged(error, "UnknownSupabaseError") && error.status === 402,
        () =>
          Effect.fail(
            ServiceError.refused(
              Services.Supabase,
              "create",
              "Supabase refused the branch: branching needs a paid plan on the project's organization, and copying data a plan that allows it.",
            ),
          ),
      ),
      asServiceCall("create", CREATE_TIMEOUT),
    );
    return { projectRef: project, branchName: branch.name, branchRef: branch.project_ref };
  });

  /** The branch the location names, or none once it is gone or another took its name. */
  const branchOf = (operation: string, supabaseLocation: SupabaseLocation) =>
    Supabase.v1GetABranch({
      ref: supabaseLocation.projectRef,
      name: supabaseLocation.branchName,
    }).pipe(
      Effect.map((branch) =>
        Option.some(branch).pipe(
          Option.filter(
            ({ project_ref, deletion_scheduled_at }) =>
              project_ref === supabaseLocation.branchRef && deletion_scheduled_at == null,
          ),
        ),
      ),
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      asServiceCall(operation),
    );

  const status = Effect.fnUntraced(function* (supabaseLocation: SupabaseLocation) {
    const branch = yield* branchOf("status", supabaseLocation);
    if (Option.isNone(branch)) return ResourceStatusAtService.Gone();
    const { status: setupStatus, preview_project_status: projectStatus } = branch.value;
    if (setupStatus === "MIGRATIONS_FAILED" || setupStatus === "FUNCTIONS_FAILED") {
      return ResourceStatusAtService.Failed({
        message: `Supabase couldn't set up the branch (${setupStatus}). Its logs are in Supabase's dashboard.`,
      });
    }
    if (projectStatus === "INIT_FAILED") {
      return ResourceStatusAtService.Failed({ message: "Supabase couldn't start the branch." });
    }
    if (
      setupStatus === "CREATING_PROJECT" ||
      setupStatus === "RUNNING_MIGRATIONS" ||
      projectStatus !== "ACTIVE_HEALTHY"
    ) {
      return ResourceStatusAtService.Creating();
    }
    return ResourceStatusAtService.Ready();
  });

  const credentials = Effect.fnUntraced(function* ({ branchRef }: SupabaseLocation) {
    const [branchConfig, poolers, apiKeys] = yield* Effect.all(
      [
        Supabase.v1GetABranchConfig({ branch_id_or_ref: branchRef }),
        Supabase.v1GetPoolerConfig({ ref: branchRef }),
        Supabase.v1GetProjectApiKeys({ ref: branchRef, reveal: "true" }),
      ],
      { concurrency: 3 },
    ).pipe(asServiceCall("credentials"));
    const password = branchConfig.db_pass;
    if (password === undefined || Redacted.value(password) === "") {
      return yield* missing("database password");
    }
    const pooler = poolers.find(
      ({ database_type, db_host }) =>
        database_type === "PRIMARY" && db_host.endsWith(SHARED_POOLER_SUFFIX),
    );
    if (pooler === undefined) return yield* missing("shared pooler");
    // A project with new API keys has publishable and secret ones; an older one, anon and service_role.
    const keyOf = (legacyName: string, type: "publishable" | "secret") => {
      const revealed = apiKeys.flatMap(({ api_key, name, type: keyType }) => {
        if (api_key === undefined || api_key === null) return [];
        return [{ apiKey: textOf(api_key), name, keyType }];
      });
      const key =
        revealed.find(({ name, keyType }) => name === legacyName && keyType !== type) ??
        revealed.find(({ keyType }) => keyType === type);
      return Option.fromNullishOr(key).pipe(Option.map(({ apiKey }) => apiKey));
    };
    const anonKey = keyOf("anon", "publishable");
    if (Option.isNone(anonKey)) return yield* missing("anon key");
    const serviceRoleKey = keyOf("service_role", "secret");
    if (Option.isNone(serviceRoleKey)) return yield* missing("service role key");
    return {
      url: Redacted.make(
        `postgresql://${encodeURIComponent(pooler.db_user)}:${encodeURIComponent(Redacted.value(password))}@${pooler.db_host}:${SESSION_PORT}/${encodeURIComponent(pooler.db_name)}?sslmode=require`,
      ),
      host: Redacted.make(pooler.db_host),
      port: Redacted.make(String(SESSION_PORT)),
      database: Redacted.make(pooler.db_name),
      user: Redacted.make(pooler.db_user),
      password,
      apiUrl: Redacted.make(`https://${branchRef}.supabase.co`),
      anonKey: Redacted.make(anonKey.value),
      serviceRoleKey: Redacted.make(serviceRoleKey.value),
      ref: Redacted.make(branchRef),
    };
  });

  const deleteBranch = Effect.fnUntraced(function* (supabaseLocation: SupabaseLocation) {
    const branch = yield* branchOf("delete", supabaseLocation);
    if (Option.isNone(branch)) return;
    const { name, is_default, persistent, parent_project_ref } = branch.value;
    if (
      !isNamedBySbx(name) ||
      is_default ||
      persistent ||
      parent_project_ref !== supabaseLocation.projectRef
    ) {
      return yield* ServiceError.refused(
        Services.Supabase,
        "delete",
        `sbx didn't make the branch ${name}, so it doesn't delete it.`,
      );
    }
    yield* Supabase.v1DeleteABranch({ branch_id_or_ref: supabaseLocation.branchRef }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.Supabase,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create: takingOverOnFailure(find, create),
    status,
    credentials,
    delete: deleteBranch,
  };
};
