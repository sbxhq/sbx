import {
  SANDBOX_HOME,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type SandboxId,
  Providers,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Headers from "effect/http/Headers";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallGuards, type CallFailure } from "../../../external/calls.ts";
import { ImageStep, replayImageSteps, shellFormOf } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type PortEndpoint,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  isPortClosedBy,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import {
  INCOMPLETE_SCRIPT_EXIT_CODE,
  cleanupCommand,
  commandFile,
  commandScript,
  shellQuote,
} from "../shell.ts";

/** Superserve has no webhooks: sbx reads a sandbox's state when it needs it. */
export const SUPERSERVE_WEBHOOK_SETUP = WebhookSetups.Unsupported;

/**
 * Where each region's API and sandboxes answer. A key names its region (`ss_live_<region>_…`) and
 * works only there, so the region is read from the key, as Superserve's SDKs read it.
 */
const SUPERSERVE_REGIONS = {
  use: { apiUrl: "https://api.superserve.ai", sandboxHost: "sandbox.superserve.ai" },
  usw: { apiUrl: "https://api-usw.superserve.ai", sandboxHost: "usw-sandbox.superserve.ai" },
} as const;

const SuperserveRegion = Schema.Literals(Record.keys(SUPERSERVE_REGIONS));
const isSuperserveRegion = Schema.is(SuperserveRegion);

const DEFAULT_REGION = SUPERSERVE_REGIONS.use;

const REGIONAL_KEY = /^ss_live_([a-z0-9]{1,17})_[A-Za-z0-9_-]{32}$/u;

/** The API and the sandboxes' host for a key, or for the API URL a connection names. */
const endpointsOf = (apiKey: string, apiUrl: string | null) => {
  if (apiUrl !== null) {
    const apiHost = new URL(apiUrl).hostname;
    const region = Object.values(SUPERSERVE_REGIONS).find(
      (endpoints) => new URL(endpoints.apiUrl).hostname === apiHost,
    );
    return { apiUrl, sandboxHost: (region ?? DEFAULT_REGION).sandboxHost };
  }
  const region = REGIONAL_KEY.exec(apiKey)?.[1] ?? "";
  if (isSuperserveRegion(region)) return SUPERSERVE_REGIONS[region];
  return DEFAULT_REGION;
};

/**
 * Superserve's states, in our words. `resuming` and `migrating` (moving a sandbox between hosts) are
 * on the way back to `active`; a deleted sandbox is gone.
 */
const SUPERSERVE_STATES: {
  readonly [
    SuperserveState in
      | "starting"
      | "active"
      | "pausing"
      | "paused"
      | "resuming"
      | "migrating"
      | "failed"
      | "deleted"
  ]: Option.Option<ProviderSandboxState>;
} = {
  starting: Option.some(ProviderSandboxStates.Starting),
  active: Option.some(ProviderSandboxStates.Running),
  pausing: Option.some(ProviderSandboxStates.Pausing),
  paused: Option.some(ProviderSandboxStates.Paused),
  resuming: Option.some(ProviderSandboxStates.Starting),
  migrating: Option.some(ProviderSandboxStates.Starting),
  failed: Option.some(ProviderSandboxStates.Failed),
  deleted: Option.none(),
};

const SuperserveState = Schema.Literals(Record.keys(SUPERSERVE_STATES));

/**
 * A sandbox as Superserve answers it. A single sandbox's answer carries its current access token,
 * which `/files` and `/exec` take instead of the API key, and the origin of its data plane when that
 * isn't the region's.
 */
const SuperserveSandbox = Schema.Struct({
  id: Schema.String,
  status: SuperserveState,
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  endpoint: Schema.optionalKey(Schema.String),
  access_token: Schema.optionalKey(Schema.String),
});
type SuperserveSandbox = typeof SuperserveSandbox.Type;

const SuperserveSnapshot = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["creating", "ready", "failed", "deleting"]),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type SuperserveSnapshot = typeof SuperserveSnapshot.Type;

const SuperserveTemplate = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["pending", "building", "ready", "failed"]),
  error_message: Schema.optionalKey(Schema.String),
});
type SuperserveTemplate = typeof SuperserveTemplate.Type;

const TemplateBuild = Schema.Struct({ id: Schema.String });

const CreatedTemplate = Schema.Struct({ id: Schema.String, build_id: Schema.String });

const PreviewToken = Schema.Struct({ token: Schema.String, header: Schema.String });

/** Superserve's error envelope: `code` is stable, `message` is for people. */
const SuperserveFailure = Schema.Struct({
  error: Schema.Struct({
    code: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
});
const decodeSuperserveFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(SuperserveFailure),
);

/** One event of `/exec/stream`: a chunk of output, or the end with the exit code or an error. */
const ExecEvent = Schema.Struct({
  stdout: Schema.optionalKey(Schema.String),
  stderr: Schema.optionalKey(Schema.String),
  finished: Schema.optionalKey(Schema.Boolean),
  exit_code: Schema.optionalKey(Schema.Int),
  error: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
});

/** One event of a template build's log. */
const BuildLogEvent = Schema.Struct({ text: Schema.optionalKey(Schema.String) });

/** Codes of a 409 or 429 that pass once Superserve finishes what it is doing. */
const TransientCode = Schema.Literals([
  "create_in_progress",
  "sandbox_pausing",
  "secret_change_in_progress",
  "rate_limited",
  "host_capacity",
]);
const isTransientCode = Schema.is(TransientCode);

/** Failed template builds a retry usually gets past, by the code their message starts with. */
const RetryableBuildCode = Schema.Literals([
  "capacity_unavailable",
  "build_timed_out",
  "infrastructure_failed",
  "dispatch_failed",
]);
const isRetryableBuildCode = Schema.is(RetryableBuildCode);

const ANSWER_EXCERPT_LENGTH = 500;

const failure = (
  operation: string,
  failureDetails: { readonly failure: CallFailure; readonly retryable: boolean; message: string },
) => new ProviderError({ providerId: Providers.Superserve, operation, ...failureDetails });

/** The data plane refused a sandbox's access token: it rotated, and a fresh one gets in. */
class AccessTokenRefused extends Schema.TaggedError<AccessTokenRefused>()("AccessTokenRefused", {
  message: Schema.String,
}) {}

/**
 * The data plane no longer routes to the sandbox (it moved) or can't reach it yet (it is being
 * restored): the data plane `GET` answers then gets in. `providerError` is the failure to give
 * when it still doesn't.
 */
class StaleDataPlane extends Schema.TaggedError<StaleDataPlane>()("StaleDataPlane", {
  providerError: ProviderError,
}) {}

const failureOfAnswer = (
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  body: string,
) => {
  const superserveFailure = Option.getOrUndefined(decodeSuperserveFailure(body));
  const code = superserveFailure?.error.code ?? "";
  let message = body.slice(0, ANSWER_EXCERPT_LENGTH);
  if (superserveFailure !== undefined) {
    message = [code, superserveFailure.error.message ?? ""]
      .filter((part) => part !== "")
      .join(": ");
  }
  if (message === "") message = `Superserve answered ${response.status}.`;
  const { status } = response;
  // A 403 is about this call (a key without write access minting a preview token), not the key.
  if (status === 401) {
    return failure(operation, { failure: "unauthorized", retryable: false, message });
  }
  if (status === 404)
    return failure(operation, { failure: "not-found", retryable: false, message });
  if (status === 402) return failure(operation, { failure: "quota", retryable: false, message });
  // A 429 with Retry-After is the request budget or a full host; without it, a limit of the team's.
  if (status === 429) {
    if (isTransientCode(code) || Option.isSome(Headers.get(response.headers, "retry-after"))) {
      return failure(operation, { failure: "unavailable", retryable: true, message });
    }
    return failure(operation, { failure: "quota", retryable: false, message });
  }
  // Retryable, but no sign Superserve is unwell, so it doesn't count toward the circuit.
  if (status === 409 && isTransientCode(code)) {
    return failure(operation, { failure: "rejected", retryable: true, message });
  }
  if (status >= 500)
    return failure(operation, { failure: "unavailable", retryable: true, message });
  return failure(operation, { failure: "rejected", retryable: false, message });
};

const decoded =
  <A, I>(operation: string, answer: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(answer)(response).pipe(
      Effect.mapError(() =>
        failure(operation, {
          failure: "unknown",
          retryable: false,
          message: "Superserve answered in a shape sbx doesn't know.",
        }),
      ),
    );

const isNotFound = (providerError: ProviderError) => providerError.failure === "not-found";

/** A reference `buildImage` returned: a template, or a snapshot of a build sandbox. */
const TEMPLATE_PREFIX = "template:";
const SNAPSHOT_PREFIX = "snapshot:";

/** What a sandbox starts from, as `POST /sandboxes` takes it. */
const sourceOf = (
  operation: string,
  reference: string,
): Effect.Effect<
  { readonly from_template: string } | { readonly from_snapshot: string },
  ProviderError
> => {
  if (reference.startsWith(TEMPLATE_PREFIX)) {
    return Effect.succeed({ from_template: reference.slice(TEMPLATE_PREFIX.length) });
  }
  if (reference.startsWith(SNAPSHOT_PREFIX)) {
    return Effect.succeed({ from_snapshot: reference.slice(SNAPSHOT_PREFIX.length) });
  }
  return Effect.fail(
    failure(operation, {
      failure: "rejected",
      retryable: false,
      message: `${reference} isn't an image sbx built on Superserve.`,
    }),
  );
};

/**
 * How long a Superserve sandbox runs before Superserve pauses it, in seconds: a backstop, since sbx
 * pauses a sandbox once its own TTL has passed unused. Each resume starts a new window.
 */
const LIFETIME_SECONDS = 24 * 60 * 60;

/** How soon a create retries while Superserve is still making the sandbox for the same key. */
const CREATE_RETRY = Duration.seconds(1);

/** How often a build looks whether its template or snapshot is ready. */
const BUILD_POLL = Duration.seconds(5);

/** A template's disk, in MiB: sbx's base image with Chrome, and a repository with its tools. */
const TEMPLATE_DISK_MIB = 20_480;

/** Superserve ends a command this long after sbx's own deadline in the VM, as a backstop. */
const COMMAND_DEADLINE_GRACE = Duration.seconds(60);

/**
 * Superserve's sandbox service, on which no preview may be published, and the ports below 1024,
 * which Superserve's previews don't reach.
 */
const SUPERSERVE_PORTS = [...Array.from({ length: 1023 }, (_, index) => 1 + index), 49_983];

/** Superserve's edge answers a published port nothing listens on with a 502 in its own words. */
const isSuperservePortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["sandbox unreachable"] },
]);

const sandboxNameOf = (sandboxId: SandboxId) => `${SANDBOX_LABEL}-${sandboxId}`;

const buildArtifactNameOf = (name: string, buildId: string) => `${name}-${buildId}`;

/**
 * The steps as Superserve's build steps: a `user` step wherever a RUN names another user (the
 * sandbox user with passwordless sudo, as sbx's base image sets it up), and the sandbox user last,
 * so sandboxes started from the template run commands as that user.
 */
const buildStepsOf = (steps: ReadonlyArray<ImageStep>) => {
  const buildSteps: Array<
    | { readonly run: string }
    | { readonly env: { readonly key: string; readonly value: string } }
    | { readonly workdir: string }
    | { readonly user: { readonly name: string; readonly sudo: boolean } }
  > = [];
  // Superserve's build steps start as root.
  let currentUser: string = "root";
  for (const imageStep of steps) {
    if (ImageStep.guards.Run(imageStep)) {
      if (imageStep.user !== currentUser) {
        buildSteps.push({
          user: { name: imageStep.user, sudo: imageStep.user === SANDBOX_USER },
        });
        // Superserve's images already have the sandbox user's home, owned by root.
        if (imageStep.user === SANDBOX_USER) {
          buildSteps.push({ run: `sudo chown ${SANDBOX_USER}: ${SANDBOX_HOME}` });
        }
        currentUser = imageStep.user;
      }
      buildSteps.push({ run: shellFormOf(imageStep.command) });
    }
    if (ImageStep.guards.Env(imageStep)) {
      buildSteps.push({ env: { key: imageStep.name, value: imageStep.value } });
    }
    if (ImageStep.guards.Workdir(imageStep)) buildSteps.push({ workdir: imageStep.path });
  }
  if (currentUser !== SANDBOX_USER) buildSteps.push({ user: { name: SANDBOX_USER, sudo: true } });
  return buildSteps;
};

/** Where sbx reaches one sandbox's `/files` and `/exec`, with its access token. */
type DataPlane = {
  readonly origin: string;
  readonly headers: Readonly<Record<string, string>>;
};

/**
 * Superserve as a provider, through its HTTP API: distilled has no Superserve SDK. Sandboxes are
 * Firecracker VMs whose pause keeps memory and disk, resumed in place. Commands and files go to the
 * sandbox's data plane with its access token, which a resume rotates, so each call reads the current
 * one. Images are templates built from sbx's steps; a build on an image sbx built runs the steps in a
 * sandbox and saves it as a snapshot.
 */
export const SuperserveClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const asProviderCall = providerCalls(
    Providers.Superserve,
    Context.empty(),
    configuration.callGuards,
  );
  const { apiUrl, sandboxHost } = endpointsOf(
    Redacted.value(configuration.apiKey),
    configuration.apiUrl,
  );

  /** Sends one request; a status other than 2xx is a `ProviderError`. */
  const send = (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, ProviderError> =>
    configuration.httpClient.execute(request).pipe(
      Effect.mapError(({ message }) =>
        failure(operation, { failure: "unavailable", retryable: true, message }),
      ),
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) =>
          response.text.pipe(
            Effect.orElseSucceed(() => ""),
            Effect.flatMap((body) => Effect.fail(failureOfAnswer(operation, response, body))),
          ),
      ),
    );

  const sendToApi = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    send(
      operation,
      request.pipe(HttpClientRequest.setHeader("x-api-key", Redacted.value(configuration.apiKey))),
    );

  const sandboxUrl = (externalId: string, path = "") =>
    `${apiUrl}/sandboxes/${encodeURIComponent(externalId)}${path}`;

  const getSandbox = (operation: string, externalId: string) =>
    sendToApi(operation, HttpClientRequest.get(sandboxUrl(externalId))).pipe(
      Effect.flatMap(decoded(operation, SuperserveSandbox)),
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<SuperserveSandbox>())),
    );

  /** The team's sandboxes whose metadata has every pair of `metadata`. */
  const listSandboxes = (operation: string, metadata: Readonly<Record<string, string>>) =>
    sendToApi(
      operation,
      HttpClientRequest.get(`${apiUrl}/sandboxes`).pipe(
        HttpClientRequest.setUrlParams(Record.mapKeys(metadata, (key) => `metadata.${key}`)),
      ),
    ).pipe(Effect.flatMap(decoded(operation, Schema.Array(SuperserveSandbox))));

  const deleteSandbox = (operation: string, externalId: string) =>
    sendToApi(operation, HttpClientRequest.delete(sandboxUrl(externalId))).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  const createSandbox = (
    operation: string,
    body: Readonly<Record<string, string | number | Readonly<Record<string, string>>>>,
    idempotencyKey?: string,
  ) =>
    sendToApi(
      operation,
      HttpClientRequest.post(`${apiUrl}/sandboxes`).pipe((request) => {
        if (idempotencyKey === undefined) return request;
        return HttpClientRequest.setHeader(request, "idempotency-key", idempotencyKey);
      }, HttpClientRequest.bodyJsonUnsafe(body)),
    ).pipe(
      Effect.retry({
        schedule: Schedule.spaced(CREATE_RETRY),
        while: (providerError) => providerError.message.startsWith("create_in_progress"),
      }),
      Effect.flatMap(decoded(operation, SuperserveSandbox)),
    );

  /** The host a sandbox's data plane and previews answer on: its own endpoint's, or the region's. */
  const sandboxHostOf = (superserveSandbox: SuperserveSandbox) => {
    if (superserveSandbox.endpoint === undefined) return sandboxHost;
    return new URL(superserveSandbox.endpoint).hostname;
  };

  /**
   * The data plane of a running sandbox, with the access token `GET` answers now. Never activated
   * here: activating resumes a paused sandbox, and a command must not wake one sbx paused.
   */
  const dataPlaneOf = Effect.fnUntraced(function* (operation: string, externalId: string) {
    const answeredSandbox = yield* getSandbox(operation, externalId);
    if (Option.isNone(answeredSandbox)) {
      return yield* failure(operation, {
        failure: "not-found",
        retryable: false,
        message: `Superserve has no sandbox ${externalId}.`,
      });
    }
    const superserveSandbox = answeredSandbox.value;
    // Retryable, but no sign Superserve is unwell, so it doesn't count toward the circuit.
    if (superserveSandbox.status !== "active" || superserveSandbox.access_token === undefined) {
      return yield* failure(operation, {
        failure: "rejected",
        retryable: true,
        message: `The sandbox is ${superserveSandbox.status} and has no access token to use.`,
      });
    }
    const dataPlane: DataPlane = {
      origin: superserveSandbox.endpoint ?? `https://${sandboxHost}`,
      headers: {
        "x-access-token": superserveSandbox.access_token,
        "x-superserve-sandbox-id": externalId,
      },
    };
    return dataPlane;
  });

  /**
   * Runs `use` against the sandbox's data plane; when its access token was refused (a resume
   * rotated it meanwhile) or its route was stale, once more with the data plane `GET` answers then,
   * as Superserve's SDK does.
   */
  const withDataPlane = <A>(
    operation: string,
    externalId: string,
    use: (
      dataPlane: DataPlane,
    ) => Effect.Effect<A, ProviderError | AccessTokenRefused | StaleDataPlane>,
  ) => {
    const again = () => dataPlaneOf(operation, externalId).pipe(Effect.flatMap(use));
    return again().pipe(
      Effect.catchTags({ AccessTokenRefused: again, StaleDataPlane: again }),
      Effect.catchTags({
        AccessTokenRefused: ({ message }) =>
          Effect.fail(failure(operation, { failure: "unavailable", retryable: true, message })),
        StaleDataPlane: ({ providerError }) => Effect.fail(providerError),
      }),
    );
  };

  const sendToDataPlane = (
    operation: string,
    dataPlane: DataPlane,
    request: HttpClientRequest.HttpClientRequest,
  ) =>
    send(
      operation,
      request.pipe(
        HttpClientRequest.prependUrl(dataPlane.origin),
        HttpClientRequest.setHeaders(dataPlane.headers),
      ),
    ).pipe(
      Effect.mapError((providerError) => {
        // The API key never reaches the data plane: a refusal there is about the access token.
        if (providerError.failure === "unauthorized") {
          return new AccessTokenRefused({
            message: "Superserve refused the sandbox's access token.",
          });
        }
        // A route still stale after a fresh read is no sign Superserve is unwell.
        if (
          providerError.failure === "not-found" &&
          providerError.message.startsWith("sandbox_route_stale")
        ) {
          return new StaleDataPlane({
            providerError: failure(operation, {
              failure: "rejected",
              retryable: true,
              message: providerError.message,
            }),
          });
        }
        if (
          providerError.failure === "unavailable" &&
          providerError.message.startsWith("sandbox_unavailable")
        ) {
          return new StaleDataPlane({ providerError });
        }
        return providerError;
      }),
    );

  /**
   * Runs a script with `bash -lc` as the sandbox user and waits for it. `/exec` has no stdin and
   * Superserve may keep a command's arguments, so the script is uploaded to a file the command
   * deletes as it opens it (`commandFile`). The upload's owner isn't documented, so the command
   * starts as root, gives the file to the sandbox user and runs as them (`runuser` keeps the
   * environment the template sets). The command writes to a file, not to the stream: the stream
   * stays open while anything holds its output, so a process the command leaves running (`cmd &`)
   * would hold it until the deadline. Only the file's end leaves the sandbox, after the command,
   * over server-sent events, whose keepalives hold the connection through a long command.
   */
  const runCommand = (externalId: string, script: string, timeout: Duration.Duration) => {
    const { path, command } = commandFile(script, timeout);
    const asSandboxUser = [
      `chown ${SANDBOX_USER}: ${shellQuote(path)} || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
      `output=$(mktemp /tmp/sbx-output-XXXXXXXX) || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
      `runuser -u ${SANDBOX_USER} -- ${command} >"$output" 2>&1 </dev/null`,
      "status=$?",
      `tail -c ${OUTPUT_TAIL_CHARACTERS * 4} "$output"`,
      'rm -f "$output"',
      'exit "$status"',
    ].join("\n");
    /** Removes the script when the command may never have opened it. */
    const removeScript = (dataPlane: DataPlane) =>
      cleanupCommand(
        sendToDataPlane(
          "exec",
          dataPlane,
          HttpClientRequest.post("/exec").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              command: "rm",
              args: ["-f", path],
              user: "root",
              timeout_s: 10,
            }),
          ),
        ),
      );
    return withDataPlane("exec", externalId, (dataPlane) =>
      sendToDataPlane(
        "exec",
        dataPlane,
        HttpClientRequest.post("/files").pipe(
          HttpClientRequest.setUrlParam("path", path),
          HttpClientRequest.bodyText(script, "application/octet-stream"),
        ),
      ).pipe(
        Effect.andThen(
          sendToDataPlane(
            "exec",
            dataPlane,
            HttpClientRequest.post("/exec/stream").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                command: "/bin/bash",
                args: ["-c", asSandboxUser],
                user: "root",
                timeout_s: Math.ceil(
                  Duration.toSeconds(Duration.sum(timeout, COMMAND_DEADLINE_GRACE)),
                ),
              }),
            ),
          ),
        ),
        Effect.flatMap((response) =>
          response.stream.pipe(
            Stream.decodeText,
            Stream.pipeThroughChannel(Sse.decodeDataSchema(ExecEvent)),
            Stream.runFold(
              () => ({
                output: "",
                exitCode: Option.none<number>(),
                error: Option.none<string>(),
              }),
              (commandOutput, { data: execEvent }) => ({
                output: outputTailOf(
                  commandOutput.output + (execEvent.stdout ?? "") + (execEvent.stderr ?? ""),
                ),
                exitCode: Option.orElse(
                  Option.fromUndefinedOr(execEvent.exit_code),
                  () => commandOutput.exitCode,
                ),
                error: Option.orElse(
                  Option.fromUndefinedOr(execEvent.error),
                  () => commandOutput.error,
                ),
              }),
            ),
            Effect.catchTag(
              "Retry",
              // A `retry:` directive carries no message of its own.
              (retry) =>
                Effect.fail(
                  failure("exec", {
                    failure: "unavailable",
                    retryable: true,
                    message: `Superserve asked to retry the command's stream after ${Duration.format(retry.duration)}.`,
                  }),
                ),
              (streamError) =>
                Effect.fail(
                  failure("exec", {
                    failure: "unavailable",
                    retryable: true,
                    message: streamError.message,
                  }),
                ),
            ),
          ),
        ),
        Effect.onError(() => removeScript(dataPlane)),
        Effect.flatMap(({ output, exitCode, error }) => {
          if (Option.isSome(error)) {
            return Effect.fail(
              failure("exec", { failure: "rejected", retryable: false, message: error.value }),
            );
          }
          if (Option.isNone(exitCode)) {
            return Effect.fail(
              failure("exec", {
                failure: "unavailable",
                retryable: true,
                message: "The command's output stream ended before the command did.",
              }),
            );
          }
          return Effect.succeed({ exitCode: exitCode.value, outputTail: output });
        }),
      ),
    );
  };

  const getTemplate = (operation: string, templateId: string) =>
    sendToApi(operation, HttpClientRequest.get(`${apiUrl}/templates/${templateId}`)).pipe(
      Effect.flatMap(decoded(operation, SuperserveTemplate)),
    );

  /** The team's template with this name, which is unique per team. */
  const findTemplate = (operation: string, templateName: string) =>
    sendToApi(
      operation,
      HttpClientRequest.get(`${apiUrl}/templates`).pipe(
        HttpClientRequest.setUrlParams({ owner: "team", q: templateName }),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, Schema.Array(SuperserveTemplate))),
      Effect.map((templates) =>
        Option.fromUndefinedOr(
          templates.find((superserveTemplate) => superserveTemplate.name === templateName),
        ),
      ),
    );

  const newestBuildOf = (operation: string, templateId: string) =>
    sendToApi(
      operation,
      HttpClientRequest.get(`${apiUrl}/templates/${templateId}/builds`).pipe(
        HttpClientRequest.setUrlParam("limit", "1"),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, Schema.Array(TemplateBuild))),
      Effect.map((templateBuilds) => Option.fromUndefinedOr(templateBuilds[0])),
    );

  /**
   * Superserve refuses to delete a template while a sandbox starts from it or a build runs (a 409
   * `conflict`): retryable once they are gone, and no sign Superserve is unwell.
   */
  const deleteTemplate = (operation: string, templateId: string) =>
    sendToApi(operation, HttpClientRequest.delete(`${apiUrl}/templates/${templateId}`)).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
      Effect.mapError((providerError) => {
        if (providerError.failure !== "rejected" || !providerError.message.startsWith("conflict"))
          return providerError;
        return failure(operation, {
          failure: "rejected",
          retryable: true,
          message: providerError.message,
        });
      }),
    );

  /**
   * What a build prints, as Superserve streams it: from its start, until it ends. The log is a
   * convenience, so failing to read it doesn't fail the build.
   */
  const streamBuildLog = (
    templateId: string,
    buildId: string,
    log: (text: string) => Effect.Effect<void>,
  ) =>
    sendToApi(
      "buildImage",
      HttpClientRequest.get(`${apiUrl}/templates/${templateId}/builds/${buildId}/logs`),
    ).pipe(
      Effect.flatMap((response) =>
        response.stream.pipe(
          Stream.decodeText,
          Stream.pipeThroughChannel(Sse.decodeDataSchema(BuildLogEvent)),
          Stream.runForEach(({ data: buildLogEvent }) => {
            const text = buildLogEvent.text ?? "";
            if (text === "" || text.endsWith("\n")) return log(text);
            return log(`${text}\n`);
          }),
        ),
      ),
      Effect.ignore,
    );

  /**
   * A build from a public image: a template built from the steps by Superserve, named after the
   * build, so a retry finds it and waits for it. A failed one is deleted and made again from this
   * attempt's steps, since a rebuild would run the steps it was made with, and their tokens may
   * have expired.
   */
  const buildTemplate = Effect.fnUntraced(function* (input: {
    readonly templateName: string;
    readonly image: string;
    readonly steps: ReadonlyArray<ImageStep>;
    readonly size: keyof typeof SANDBOX_SIZES;
    readonly log: (text: string) => Effect.Effect<void>;
  }) {
    let existing = yield* findTemplate("buildImage", input.templateName);
    if (Option.isSome(existing) && existing.value.status === "failed") {
      yield* deleteTemplate("buildImage", existing.value.id);
      existing = Option.none();
    }
    let templateId: string;
    let buildId: Option.Option<string> = Option.none();
    if (Option.isNone(existing)) {
      const createdTemplate = yield* sendToApi(
        "buildImage",
        HttpClientRequest.post(`${apiUrl}/templates`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            name: input.templateName,
            vcpu: SANDBOX_SIZES[input.size].cpu,
            memory_mib: SANDBOX_SIZES[input.size].memoryMegabytes,
            disk_mib: TEMPLATE_DISK_MIB,
            build_spec: { from: input.image, steps: buildStepsOf(input.steps) },
          }),
        ),
      ).pipe(Effect.flatMap(decoded("buildImage", CreatedTemplate)));
      templateId = createdTemplate.id;
      buildId = Option.some(createdTemplate.build_id);
    } else {
      templateId = existing.value.id;
    }
    yield* input.log(`Superserve template ${input.templateName} (${templateId})\n`);
    if (Option.isNone(buildId)) {
      buildId = Option.map(yield* newestBuildOf("buildImage", templateId), ({ id }) => id);
    }
    if (Option.isSome(buildId)) yield* streamBuildLog(templateId, buildId.value, input.log);
    const builtTemplate = yield* getTemplate("buildImage", templateId).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(BUILD_POLL),
        // oxlint-disable-next-line sbx/no-provider-state-polling -- a template build, not a VM: buildImage waits for its own build to end
        until: (superserveTemplate) =>
          superserveTemplate.status === "ready" || superserveTemplate.status === "failed",
      }),
    );
    return yield* templateOutcome(builtTemplate);
  });

  const templateOutcome = Effect.fnUntraced(function* (superserveTemplate: SuperserveTemplate) {
    if (superserveTemplate.status === "ready") {
      return ImageBuild.cases.Built.make({
        reference: `${TEMPLATE_PREFIX}${superserveTemplate.id}`,
      });
    }
    const message = superserveTemplate.error_message ?? "Superserve's build failed.";
    // Superserve's own trouble: the template stays, and a retry builds it again.
    if (isRetryableBuildCode(message.split(":")[0] ?? "")) {
      return yield* failure("buildImage", { failure: "unavailable", retryable: true, message });
    }
    yield* deleteTemplate("buildImage", superserveTemplate.id).pipe(Effect.ignore);
    return ImageBuild.cases.BuildFailed.make({ message });
  });

  /**
   * The sandboxes a build started that are still there, by its label: Superserve lists no deleted
   * sandbox, so a snapshot is found only while its build sandbox is there.
   */
  const buildSandboxesOf = (operation: string, buildId: string) =>
    listSandboxes(operation, { [BUILD_LABEL]: buildId });

  const snapshotsOf = (operation: string, externalId: string) =>
    sendToApi(operation, HttpClientRequest.get(sandboxUrl(externalId, "/snapshots"))).pipe(
      Effect.flatMap(decoded(operation, Schema.Array(SuperserveSnapshot))),
    );

  const deleteSnapshot = (operation: string, snapshotId: string) =>
    sendToApi(operation, HttpClientRequest.delete(`${apiUrl}/snapshots/${snapshotId}`)).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  /**
   * Deletes the sandboxes a build started that are still there, except one whose snapshot is still
   * being saved: the next attempt finds that snapshot through it and waits for it. Left behind, it
   * pauses after the longest build and is deleted as it pauses.
   */
  const deleteBuildSandboxes = Effect.fnUntraced(function* (operation: string, buildId: string) {
    const buildSandboxes = yield* buildSandboxesOf(operation, buildId);
    for (const buildSandbox of buildSandboxes) {
      const snapshots = yield* snapshotsOf(operation, buildSandbox.id);
      if (snapshots.some((superserveSnapshot) => superserveSnapshot.status === "creating"))
        continue;
      yield* deleteSandbox(operation, buildSandbox.id);
    }
  });

  /** The snapshot once Superserve has finished saving it, ready or not. */
  const settledSnapshot = (superserveSnapshot: SuperserveSnapshot) => {
    if (superserveSnapshot.status !== "creating") return Effect.succeed(superserveSnapshot);
    return sendToApi(
      "buildImage",
      HttpClientRequest.get(`${apiUrl}/snapshots/${superserveSnapshot.id}`),
    ).pipe(
      Effect.flatMap(decoded("buildImage", SuperserveSnapshot)),
      Effect.repeat({
        schedule: Schedule.spaced(BUILD_POLL),
        // oxlint-disable-next-line sbx/no-provider-state-polling -- a snapshot buildImage saves, not a VM
        until: (polledSnapshot) => polledSnapshot.status !== "creating",
      }),
    );
  };

  /**
   * A snapshot an earlier attempt of the build saved, waited for while it is still being saved, so
   * a retry neither builds it again nor leaves a second one behind.
   */
  const savedBuildSnapshot = Effect.fnUntraced(function* (buildId: string, snapshotName: string) {
    const buildSandboxes = yield* buildSandboxesOf("buildImage", buildId);
    for (const buildSandbox of buildSandboxes) {
      const snapshots = yield* snapshotsOf("buildImage", buildSandbox.id);
      for (const superserveSnapshot of snapshots) {
        if (superserveSnapshot.name !== snapshotName) continue;
        const saved = yield* settledSnapshot(superserveSnapshot);
        if (saved.status === "ready") return Option.some(saved);
      }
    }
    return Option.none<SuperserveSnapshot>();
  });

  /**
   * A build on an image sbx built: a sandbox from it, labelled with the build, runs the steps and is
   * saved as a snapshot of its memory and disk, which outlives the sandbox, then deleted. Sandboxes
   * from the snapshot keep the size of the image it started from.
   */
  const buildInSandbox = Effect.fnUntraced(
    function* (input: {
      readonly buildId: string;
      readonly snapshotName: string;
      readonly reference: string;
      readonly steps: ReadonlyArray<ImageStep>;
      readonly log: (text: string) => Effect.Effect<void>;
    }) {
      const saved = yield* savedBuildSnapshot(input.buildId, input.snapshotName);
      if (Option.isSome(saved)) {
        return ImageBuild.cases.Built.make({ reference: `${SNAPSHOT_PREFIX}${saved.value.id}` });
      }
      // A build that was cut off (a crash, a deadline) may have left its sandbox behind.
      yield* deleteBuildSandboxes("buildImage", input.buildId);
      const buildSandbox = yield* createSandbox("buildImage", {
        name: `${BUILD_LABEL}-${input.buildId}`,
        ...(yield* sourceOf("buildImage", input.reference)),
        metadata: { [BUILD_LABEL]: input.buildId },
        preview_access: "private",
        // A build sandbox left behind pauses after the longest build and is deleted as it pauses.
        timeout_seconds: BUILD_TIMEOUT_MINUTES * 60,
        auto_delete_seconds: 0,
      });
      yield* input.log(`Superserve sandbox ${buildSandbox.id}\n`);
      const stepFailure = yield* replayImageSteps(
        input.steps,
        (command, cwd) =>
          runCommand(
            buildSandbox.id,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
          ),
        input.log,
      );
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* input.log(`▸ saving snapshot ${input.snapshotName}\n`);
      const snapshot = yield* sendToApi(
        "buildImage",
        HttpClientRequest.post(sandboxUrl(buildSandbox.id, "/snapshot")).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            name: input.snapshotName,
            idempotency_key: input.buildId,
          }),
        ),
      ).pipe(
        Effect.flatMap(decoded("buildImage", SuperserveSnapshot)),
        Effect.flatMap(settledSnapshot),
      );
      // Every step worked, so a snapshot that can't be saved is Superserve's failure, not the build's.
      if (snapshot.status !== "ready") {
        return yield* failure("buildImage", {
          failure: "unavailable",
          retryable: true,
          message: `Saving the snapshot ended ${snapshot.status}.`,
        });
      }
      return ImageBuild.cases.Built.make({ reference: `${SNAPSHOT_PREFIX}${snapshot.id}` });
    },
    (build, input) =>
      build.pipe(
        Effect.ensuring(deleteBuildSandboxes("buildImage", input.buildId).pipe(Effect.ignore)),
      ),
  );

  const destroy = (externalId: string) =>
    deleteSandbox("destroy", externalId).pipe(asProviderCall("destroy"));

  return {
    providerId: Providers.Superserve,

    webhooks: Option.none(),

    // Superserve's Idempotency-Key makes a retried create (same key and body, within a day) answer
    // the sandbox the first made; one still being made answers a 409 to try again shortly. Images
    // carry their size, so a sandbox starts at its image's.
    create: ({ sandboxId, operationId, image }) =>
      sourceOf("create", image).pipe(
        Effect.flatMap((source) =>
          createSandbox(
            "create",
            {
              name: sandboxNameOf(sandboxId),
              ...source,
              metadata: { [SANDBOX_LABEL]: sandboxId },
              preview_access: "private",
              timeout_seconds: LIFETIME_SECONDS,
            },
            operationId,
          ),
        ),
        Effect.map(({ id }) => id),
        asProviderCall("create", CREATE_TIMEOUT),
      ),

    state: (externalId) =>
      getSandbox("state", externalId).pipe(
        Effect.map(
          Option.flatMap((superserveSandbox) => SUPERSERVE_STATES[superserveSandbox.status]),
        ),
        asProviderCall("state"),
      ),

    // Superserve answers a paused sandbox with 204 and one already pausing with 202; asked to answer
    // at once, it doesn't hold the request while it saves memory and disk.
    pause: (externalId) =>
      sendToApi(
        "pause",
        HttpClientRequest.post(sandboxUrl(externalId, "/pause")).pipe(
          HttpClientRequest.setHeader("prefer", "respond-async"),
        ),
      ).pipe(Effect.asVoid, asProviderCall("pause")),

    // Superserve resumes in place, answers a running sandbox as it is, and holds the request until
    // the sandbox runs; a pause still finishing answers a 409 to try again.
    resume: ({ externalId }) =>
      sendToApi("resume", HttpClientRequest.post(sandboxUrl(externalId, "/resume"))).pipe(
        Effect.as(externalId),
        asProviderCall("resume", CREATE_TIMEOUT),
      ),

    destroy,

    // Publishing again with an explicit access keeps the port private and is idempotent; a minted
    // token stays valid until the port is rotated or unpublished. Previews answer on the host of
    // the sandbox's own endpoint, where it has one.
    portEndpoint: Effect.fnUntraced(function* ({
      externalId,
      port,
    }: Parameters<ProviderClient["portEndpoint"]>[0]) {
      const answeredSandbox = yield* getSandbox("portEndpoint", externalId);
      if (Option.isNone(answeredSandbox)) {
        return yield* failure("portEndpoint", {
          failure: "not-found",
          retryable: false,
          message: `Superserve has no sandbox ${externalId}.`,
        });
      }
      yield* sendToApi(
        "portEndpoint",
        HttpClientRequest.post(sandboxUrl(externalId, "/preview-ports")).pipe(
          HttpClientRequest.bodyJsonUnsafe({ port, access: "private" }),
        ),
      );
      const { token, header } = yield* sendToApi(
        "portEndpoint",
        HttpClientRequest.post(sandboxUrl(externalId, `/preview-ports/${port}/token`)).pipe(
          HttpClientRequest.bodyJsonUnsafe({}),
        ),
      ).pipe(Effect.flatMap(decoded("portEndpoint", PreviewToken)));
      const portEndpoint: PortEndpoint = {
        origin: Redacted.make(
          `https://${port}-${externalId}.${sandboxHostOf(answeredSandbox.value)}`,
        ),
        // PreviewProxy compares header names in lowercase.
        headers: { [header.toLowerCase()]: Redacted.make(token) },
        cookies: {},
      };
      return portEndpoint;
    }, asProviderCall("portEndpoint")),

    isPortClosed: isSuperservePortClosed,

    reservedPorts: SUPERSERVE_PORTS,

    checkKey: sendToApi(
      "checkKey",
      HttpClientRequest.get(`${apiUrl}/sandboxes`).pipe(
        HttpClientRequest.setUrlParam("limit", "1"),
      ),
    ).pipe(Effect.asVoid, asProviderCall("checkKey")),

    labelledSandboxes: listSandboxes("list", {}).pipe(
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((superserveSandbox) => {
          const sandboxId = superserveSandbox.metadata?.[SANDBOX_LABEL];
          if (sandboxId === undefined || Option.isNone(SUPERSERVE_STATES[superserveSandbox.status]))
            return [];
          return [{ sandboxId, externalId: superserveSandbox.id }];
        }),
      ),
    ),

    destroyLeaks: ({ sandboxId, keep }) =>
      listSandboxes("list", { [SANDBOX_LABEL]: sandboxId }).pipe(
        asProviderCall("list"),
        Effect.flatMap((labelled) =>
          Effect.forEach(
            labelled.filter((superserveSandbox) => superserveSandbox.id !== keep),
            (leak) => destroy(leak.id),
            { discard: true },
          ),
        ),
      ),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    // A public image is a template Superserve builds from the steps, at the size given; Superserve's
    // build can only start from an OCI image, so a build on an image sbx built runs in a sandbox.
    // Each build is its own template or snapshot, named after the build.
    buildImage: ({ buildId, name, from, steps, size, log }) =>
      ImageSource.$match(from, {
        PublicImage: ({ image }) =>
          buildTemplate({
            templateName: buildArtifactNameOf(name, buildId),
            image,
            steps,
            size,
            log,
          }),
        BuiltImage: ({ reference }) =>
          buildInSandbox({
            buildId,
            snapshotName: buildArtifactNameOf(name, buildId),
            reference,
            steps,
            log,
          }),
      }).pipe(asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES))),

    // The build's template (its build cancelled first, since Superserve won't delete a template
    // that is building), its sandboxes and their snapshots.
    discardBuild: Effect.fnUntraced(function* ({
      buildId,
      name,
    }: Parameters<ProviderClient["discardBuild"]>[0]) {
      const template = yield* findTemplate("discardBuild", buildArtifactNameOf(name, buildId));
      if (Option.isSome(template)) {
        const templateBuild = yield* newestBuildOf("discardBuild", template.value.id);
        if (Option.isSome(templateBuild)) {
          yield* sendToApi(
            "discardBuild",
            HttpClientRequest.delete(
              `${apiUrl}/templates/${template.value.id}/builds/${templateBuild.value.id}`,
            ),
          ).pipe(Effect.catchIf(isNotFound, () => Effect.void));
        }
        yield* deleteTemplate("discardBuild", template.value.id);
      }
      const buildSandboxes = yield* buildSandboxesOf("discardBuild", buildId);
      for (const buildSandbox of buildSandboxes) {
        const snapshots = yield* snapshotsOf("discardBuild", buildSandbox.id);
        yield* Effect.forEach(
          snapshots,
          (superserveSnapshot) => deleteSnapshot("discardBuild", superserveSnapshot.id),
          { discard: true },
        );
        yield* deleteSandbox("discardBuild", buildSandbox.id);
      }
    }, asProviderCall("discardBuild")),

    deleteImage: (reference) =>
      sourceOf("deleteImage", reference).pipe(
        Effect.flatMap((source) => {
          if ("from_template" in source) return deleteTemplate("deleteImage", source.from_template);
          return deleteSnapshot("deleteImage", source.from_snapshot);
        }),
        asProviderCall("deleteImage"),
      ),
  };
};
