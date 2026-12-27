import {
  type AccountSettings,
  type ServiceResourceId,
  Services,
  type TinybirdOptions,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

/**
 * Tinybird's regions, each its own API host; a workspace and its token live in one. The account's
 * `region` setting is one of these or an https URL of its own.
 */
const TINYBIRD_REGIONS = [
  { value: "https://api.tinybird.co", label: "GCP Europe (Frankfurt)" },
  { value: "https://api.europe-west2.gcp.tinybird.co", label: "GCP Europe (London)" },
  { value: "https://api.us-east.tinybird.co", label: "GCP US East (Virginia)" },
  {
    value: "https://api.northamerica-northeast2.gcp.tinybird.co",
    label: "GCP North America (Toronto)",
  },
  { value: "https://api.eu-central-1.aws.tinybird.co", label: "AWS Europe (Frankfurt)" },
  { value: "https://api.eu-west-1.aws.tinybird.co", label: "AWS Europe (Ireland)" },
  { value: "https://api.us-east.aws.tinybird.co", label: "AWS US East (Virginia)" },
  { value: "https://api.us-west-2.aws.tinybird.co", label: "AWS US West (Oregon)" },
  { value: "https://api.ap-east-1.aws.tinybird.co", label: "AWS Asia Pacific (Hong Kong)" },
  { value: "https://api.ap-southeast-2.aws.tinybird.co", label: "AWS Asia Pacific (Sydney)" },
] as const;

/**
 * Tinybird's API reference leaves its branch endpoints out, so these are the paths its own CLI
 * calls, checked live on 2026-12-01. A Forward workspace's branches are listed and made only by
 * version 1, whose listing carries each branch's token; deleting exists only in version 0.
 */
const PATHS = {
  check: "/v0/datasources",
  branches: "/v1/environments",
  branch: (branchId: string) => `/v0/environments/${branchId}`,
  job: (jobId: string) => `/v0/jobs/${jobId}`,
};

const Branch = Schema.Struct({ id: Schema.String, name: Schema.String, token: Schema.String });
const Branches = Schema.Struct({ environments: Schema.Array(Branch) });
const StartedJob = Schema.Struct({ job: Schema.Struct({ id: Schema.String }) });
/** A job's statuses, as Tinybird's jobs reference lists them. */
const JobStatuses = {
  Waiting: "waiting",
  Working: "working",
  Done: "done",
  Error: "error",
  Cancelling: "cancelling",
  Cancelled: "cancelled",
} as const;

const Job = Schema.Struct({
  status: Schema.Literals(Object.values(JobStatuses)),
  error: Schema.optionalKey(Schema.String),
});

/** A resource is a branch of the account's workspace, at its region's host, made by a job. */
const TinybirdLocation = Schema.Struct({
  host: Schema.String,
  branch: Schema.String,
  job: Schema.String,
});
type TinybirdLocation = typeof TinybirdLocation.Type;

type TinybirdSettings = { readonly region: string };

/** A branch name in Tinybird's rules (letters, digits, `_`): `sbx_` and the id's random part. */
const branchNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx_${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (branchName: string) => /^sbx_[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(branchName);

const failure = (
  operation: string,
  failureDetails: Pick<ServiceError, "failure" | "retryable" | "message">,
) => new ServiceError({ serviceId: Services.Tinybird, operation, ...failureDetails });

const decodeErrorAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

/**
 * Tinybird answers a token it doesn't know (another region's, or a revoked one) with a 403 whose
 * error says so; any other 403 is the token's scopes refusing this call.
 */
const isKeyRefusal = (body: string) =>
  Option.exists(decodeErrorAnswer(body), ({ error }) =>
    error.startsWith("invalid authentication token"),
  );

/** What an answer's status means, the same words as the other services' errors. */
const failureOfStatus = (operation: string, status: number, body: string) => {
  if (status === 401 || (status === 403 && isKeyRefusal(body))) {
    return failure(operation, {
      failure: "unauthorized",
      retryable: false,
      message: "Tinybird refused the token here (wrong region, or not a workspace admin token).",
    });
  }
  if (status === 404) {
    return failure(operation, { failure: "not-found", retryable: false, message: body });
  }
  if (status === 429 || status >= 500) {
    return failure(operation, { failure: "unavailable", retryable: true, message: body });
  }
  return ServiceError.refused(Services.Tinybird, operation, body);
};

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(TinybirdLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Tinybird,
        operation,
        "The resource's recorded location isn't a Tinybird branch.",
      ),
    ),
  );

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) => {
  const region = serviceAccountSettings["region"];
  if (region === undefined || region === "") {
    return Effect.fail(
      ServiceError.refused(
        Services.Tinybird,
        operation,
        "Choose the workspace's region.",
        "region",
      ),
    );
  }
  return Effect.succeed({ region });
};

/**
 * A branch per sandbox of the workspace whose admin token the account holds. Its HTTP API is
 * called directly, through the same call layer as every service: distilled's Tinybird SDK is
 * generated from the API reference, which has no branch endpoints.
 */
export const TinybirdClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Tinybird, TinybirdSettings, TinybirdLocation> => {
  const asServiceCall = serviceCalls(Services.Tinybird, Context.empty(), configuration.callGuards);

  /** Sends one request with the token and decodes a 2xx answer; any other is a `ServiceError`. */
  const send = <A, I>(
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    answer: Schema.Codec<A, I>,
  ) =>
    configuration.httpClient
      .execute(HttpClientRequest.bearerToken(request, configuration.apiKey))
      .pipe(
        Effect.mapError(({ message }) =>
          failure(operation, { failure: "unavailable", retryable: true, message }),
        ),
        Effect.flatMap((response) => {
          if (response.status >= 200 && response.status < 300) {
            return HttpClientResponse.schemaBodyJson(answer)(response).pipe(
              Effect.mapError(() =>
                failure(operation, {
                  failure: "unknown",
                  retryable: false,
                  message: "Tinybird answered in a shape sbx doesn't know.",
                }),
              ),
            );
          }
          return response.text.pipe(
            Effect.orElseSucceed(() => ""),
            Effect.flatMap((body) =>
              Effect.fail(failureOfStatus(operation, response.status, body)),
            ),
          );
        }),
      );

  const checkRegion = (operation: string, host: string) =>
    send(operation, HttpClientRequest.get(`${host}${PATHS.check}`), Schema.Json).pipe(
      Effect.asVoid,
      asServiceCall(operation),
    );

  const branchesAt = (operation: string, host: string) =>
    send(operation, HttpClientRequest.get(`${host}${PATHS.branches}`), Branches).pipe(
      Effect.map(({ environments }) => environments),
      asServiceCall(operation),
    );

  const check = ({ region }: TinybirdSettings) => checkRegion("check", region);

  /**
   * The region is the one whose host takes the token: a token works only in its own. Refused in
   * every region, the token is wrong; a region that couldn't be asked leaves it for the person.
   */
  const detect = Effect.gen(function* () {
    let refusedEverywhere = true;
    for (const region of TINYBIRD_REGIONS) {
      const answered = yield* checkRegion("detect", region.value).pipe(Effect.result);
      if (Result.isSuccess(answered)) return { region: region.value };
      if (answered.failure.failure !== "unauthorized") refusedEverywhere = false;
    }
    if (refusedEverywhere) {
      return yield* failure("detect", {
        failure: "unauthorized",
        retryable: false,
        message: "No Tinybird region accepts this token.",
      });
    }
    return {};
  });

  const find = Effect.fnUntraced(function* (
    { region: host }: TinybirdSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = branchNameOf(serviceResourceId);
    const branch = (yield* branchesAt("find", host)).find((candidate) => candidate.name === name);
    return Option.map(Option.fromNullishOr(branch), () => ({ host, branch: name, job: "" }));
  });

  const create = Effect.fnUntraced(function* (
    { region: host }: TinybirdSettings,
    serviceResourceId: ServiceResourceId,
    tinybirdOptions: TinybirdOptions,
  ) {
    const name = branchNameOf(serviceResourceId);
    let startingData = "";
    if (tinybirdOptions.data === "last-partition") startingData = "last_partition";
    const { job } = yield* send(
      "create",
      HttpClientRequest.post(`${host}${PATHS.branches}`).pipe(
        HttpClientRequest.setUrlParams({ name, data: startingData }),
      ),
      StartedJob,
    ).pipe(asServiceCall("create", CREATE_TIMEOUT));
    return { host, branch: name, job: job.id };
  });

  const branchNamed = (operation: string, host: string, name: string) =>
    branchesAt(operation, host).pipe(
      Effect.map((branches) =>
        Option.fromNullishOr(branches.find((candidate) => candidate.name === name)),
      ),
    );

  /**
   * Ready once its job is done and it is listed. A branch is listed within a second, while its job
   * still copies the parent's data sources and pipes in, which takes minutes for a large project.
   * A resource found by name has no job, and a job Tinybird no longer keeps is done.
   */
  const status = Effect.fnUntraced(function* ({ host, branch, job }: TinybirdLocation) {
    if (job !== "") {
      const { status: jobStatus, error } = yield* send(
        "status",
        HttpClientRequest.get(`${host}${PATHS.job(job)}`),
        Job,
      ).pipe(
        asServiceCall("status"),
        Effect.catchIf(
          (serviceError) => serviceError.failure === "not-found",
          () => Effect.succeed({ status: JobStatuses.Done, error: undefined }),
        ),
      );
      if (jobStatus === JobStatuses.Waiting || jobStatus === JobStatuses.Working)
        return ResourceStatusAtService.Creating();
      if (jobStatus === JobStatuses.Error) {
        return ResourceStatusAtService.Failed({
          message: error ?? "Tinybird couldn't make the branch.",
        });
      }
    }
    if (Option.isSome(yield* branchNamed("status", host, branch))) {
      return ResourceStatusAtService.Ready();
    }
    return ResourceStatusAtService.Gone();
  });

  const credentials = Effect.fnUntraced(function* ({ host, branch }: TinybirdLocation) {
    const listed = yield* branchNamed("credentials", host, branch);
    if (Option.isNone(listed))
      return yield* ServiceError.refused(Services.Tinybird, "credentials", "The branch is gone.");
    const { token } = listed.value;
    return {
      host: Redacted.make(host),
      workspace: Redacted.make(branch),
      token: Redacted.make(token),
    };
  });

  const deleteBranch = Effect.fnUntraced(function* ({ host, branch }: TinybirdLocation) {
    if (!isNamedBySbx(branch)) {
      return yield* ServiceError.refused(
        Services.Tinybird,
        "delete",
        `sbx didn't make the branch ${branch}, so it doesn't delete it.`,
      );
    }
    const listed = yield* branchNamed("delete", host, branch);
    if (Option.isNone(listed)) return;
    yield* send(
      "delete",
      HttpClientRequest.delete(`${host}${PATHS.branch(listed.value.id)}`),
      Schema.Json,
    ).pipe(asServiceCall("delete"));
  });

  return {
    serviceId: Services.Tinybird,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices: () => Effect.succeed([]),
    find,
    create,
    status,
    credentials,
    delete: deleteBranch,
  };
};
