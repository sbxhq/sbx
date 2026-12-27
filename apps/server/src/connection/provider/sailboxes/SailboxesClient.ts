import {
  Providers,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type SandboxId,
  type SandboxSize,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ndjson from "effect/encoding/Ndjson";
import * as Headers from "effect/http/Headers";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallFailure, type CallGuards } from "../../../external/calls.ts";
import { type ImageStep, replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  type PortEndpoint,
  ImageSource,
  isPortClosedBy,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import { INCOMPLETE_SCRIPT_EXIT_CODE, commandArguments, commandScript } from "../shell.ts";

/** Sail sends no webhooks for Sailboxes: sbx reads a Sailbox's state when it needs it. */
export const SAILBOXES_WEBHOOK_SETUP = WebhookSetups.Unsupported;

const SAILBOX_API_URL = "https://sailbox-api.sailresearch.com/v1";

/** Apps are served by Sail's main API; the same key works there. */
const APPS_API_URL = "https://api.sailresearch.com/v1";

/** Every Sailbox belongs to an app: sbx's are in one, made the first time sbx needs it. */
const APP_NAME = "sbx";

/**
 * Sail's statuses, in our words. `sleeping` is Sail's own idle sleep (or a sleep someone asked for),
 * which the next command or request wakes, so it reads as running; only `paused`, which sbx's pause
 * asks for and only a resume ends, reads as paused. `resuming` also covers Sail moving a Sailbox to
 * another machine. A terminated Sailbox is gone.
 */
const SAILBOX_STATES: {
  readonly [
    SailboxStatus in
      | "creating"
      | "running"
      | "pausing"
      | "paused"
      | "sleeping"
      | "resuming"
      | "terminating"
      | "terminated"
      | "failed"
  ]: Option.Option<ProviderSandboxState>;
} = {
  creating: Option.some(ProviderSandboxStates.Starting),
  running: Option.some(ProviderSandboxStates.Running),
  pausing: Option.some(ProviderSandboxStates.Pausing),
  paused: Option.some(ProviderSandboxStates.Paused),
  sleeping: Option.some(ProviderSandboxStates.Running),
  resuming: Option.some(ProviderSandboxStates.Starting),
  terminating: Option.none(),
  terminated: Option.none(),
  failed: Option.some(ProviderSandboxStates.Failed),
};

const SailboxStatus = Schema.Literals(Record.keys(SAILBOX_STATES));
const isSailboxStatus = Schema.is(SailboxStatus);

/** Sailboxes that still hold resources: a terminating one is already on its way out. */
const ENDED_STATUSES = "terminating,terminated";

/** Sail's status is an open set; `initiated_by` says whether a call (`user`) or Sail moved it. */
const Sailbox = Schema.Struct({
  sailbox_id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  // oxlint-disable-next-line sbx/literal-status-fields -- Sail's status is an open set: one newer than this client reads as starting, and a build's failure quotes it
  status: Schema.String,
  initiated_by: Schema.optionalKey(Schema.String),
});
type Sailbox = typeof Sailbox.Type;

const SailboxPage = Schema.Struct({ data: Schema.Array(Sailbox), has_more: Schema.Boolean });

const ResumedSailbox = Schema.Struct({
  // oxlint-disable-next-line sbx/literal-status-fields -- Sail documents no closed set of resume states; only `terminal_unavailable` refuses the resume
  resume_state: Schema.String,
  error_message: Schema.optionalKey(Schema.String),
});

const Listener = Schema.Struct({
  protocol: Schema.String,
  public_url: Schema.optionalKey(Schema.String),
});

const SailApp = Schema.Struct({ id: Schema.String });

const SailCheckpoint = Schema.Struct({ checkpoint_id: Schema.String });

const CheckpointPage = Schema.Struct({ data: Schema.Array(SailCheckpoint) });

/** An int64, which Sail may write as a decimal string. */
const StdinAccepted = Schema.Struct({
  accepted_through: Schema.Union([Schema.Finite, Schema.FiniteFromString]),
});

/** Sail's error envelope; sbx reads only its `message`, which is for people. */
const SailFailure = Schema.Struct({
  error: Schema.Struct({ message: Schema.optionalKey(Schema.String) }),
});
const decodeSailFailure = Schema.decodeUnknownOption(Schema.fromJsonString(SailFailure));

/**
 * One line of `/exec`'s stream: `started` with the exec's id, `stdout` and `stderr` with base64
 * `data`, `heartbeat`, then `exit` with the exit code, or `error` when Sail lost the command.
 */
const ExecEvent = Schema.Struct({
  // oxlint-disable-next-line sbx/literal-status-fields -- Sail adds event types (`heartbeat`); one this client doesn't know is skipped, not a failed command
  type: Schema.String,
  exec_request_id: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.String),
  // oxlint-disable-next-line sbx/literal-status-fields -- an exit status is passed on as Sail wrote it and checked with isLostExecStatus; the file compares a Sailbox's status
  status: Schema.optionalKey(Schema.String),
  return_code: Schema.optionalKey(Schema.Int),
  error_code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

/** Exit statuses that say Sail lost track of the command, not how it ended. */
const LostExecStatus = Schema.Literals(["worker_lost", "unspecified"]);
const isLostExecStatus = Schema.is(LostExecStatus);

const ANSWER_EXCERPT_LENGTH = 500;

const failure = (
  operation: string,
  failureDetails: { readonly failure: CallFailure; readonly retryable: boolean; message: string },
) => new ProviderError({ providerId: Providers.Sailboxes, operation, ...failureDetails });

const isProviderError = Schema.is(ProviderError);

/**
 * Sail's answer as a `ProviderError`, with Sail's own message. A 409 is a status that doesn't allow
 * the call (a pause still saving, a resume under way), which passes for lifecycle calls
 * (`transientConflict`), and otherwise says the request can't work as written.
 */
const failureOfAnswer = (
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  body: string,
  transientConflict: boolean,
) => {
  const sailFailure = Option.getOrUndefined(decodeSailFailure(body));
  let message = sailFailure?.error.message ?? body.slice(0, ANSWER_EXCERPT_LENGTH);
  if (message === "") message = `Sail answered ${response.status}.`;
  const { status } = response;
  // A 403 is about this call (a scope, someone else's private Sailbox, billing), not the key.
  if (status === 401) {
    return failure(operation, { failure: "unauthorized", retryable: false, message });
  }
  if (status === 402) return failure(operation, { failure: "quota", retryable: false, message });
  if (status === 404)
    return failure(operation, { failure: "not-found", retryable: false, message });
  if (status === 409 && transientConflict) {
    return failure(operation, { failure: "unavailable", retryable: true, message });
  }
  // With Retry-After the request never ran; without it, it ran into a limit of the organization's.
  if (status === 429) {
    if (Option.isSome(Headers.get(response.headers, "retry-after"))) {
      return failure(operation, { failure: "unavailable", retryable: true, message });
    }
    return failure(operation, { failure: "quota", retryable: false, message });
  }
  if (status === 501)
    return failure(operation, { failure: "unsupported", retryable: false, message });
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
          message: "Sail answered in a shape sbx doesn't know.",
        }),
      ),
    );

const isNotFound = (providerError: ProviderError) => providerError.failure === "not-found";

/**
 * A Sailbox's state. A pause or sleep Sail started on its own (`initiated_by` is `system`) is an idle
 * sleep on its way, which the next command undoes, so only one a call asked for reads as pausing. A
 * status newer than this client reads as starting, so an operation waits and reads it again.
 */
const stateOf = (sailbox: Sailbox): Option.Option<ProviderSandboxState> => {
  if (!isSailboxStatus(sailbox.status)) return Option.some(ProviderSandboxStates.Starting);
  if (sailbox.status === "pausing" && sailbox.initiated_by !== "user") {
    return Option.some(ProviderSandboxStates.Running);
  }
  return SAILBOX_STATES[sailbox.status];
};

/**
 * Sailboxes have no labels, so a label is the Sailbox's name, `<label>=<value>`, which no other
 * label's name starts with.
 */
const labelledName = (label: string, value: string) => `${label}=${value}`;

const labelValueOf = (label: string, name: string | undefined) => {
  if (name === undefined || !name.startsWith(`${label}=`)) return Option.none<string>();
  return Option.some(name.slice(label.length + 1));
};

const sandboxNameOf = (sandboxId: SandboxId) => labelledName(SANDBOX_LABEL, sandboxId);

const buildCheckpointNameOf = (name: string, buildId: string) => `${name}-${buildId}`;

/** How long a build's checkpoint lasts: Sail's default is seven days, an image should outlive that. */
const CHECKPOINT_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

/** A build Sailbox left behind ends itself a while after the longest build. */
const BUILD_SAILBOX_LIFETIME_SECONDS = (BUILD_TIMEOUT_MINUTES + 30) * 60;

/** Sail ends a command this long after sbx's own deadline in the VM, as a backstop. */
const COMMAND_DEADLINE_GRACE = Duration.seconds(60);

/** Sail takes at most 256 KiB of stdin per write. */
const STDIN_CHUNK_BYTES = 64 * 1024;

/** How long a stdin write waits when the command's input buffer was full. */
const STDIN_RETRY = Duration.millis(200);

/** Sail's own ports in every Sailbox, which can't be published. */
const SAILBOX_PORTS = [22, 10_000, 10_001, 15_001, 15_002];

/**
 * Sail answers a published port nothing listens on with a 502 whose message is
 * `port N: connection refused`, after trying to connect for two minutes.
 */
const isSailboxPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: ["connection refused"] }]);

/** Runs its arguments with their output in a file, then prints the file's end and exits as they did. */
const OUTPUT_TO_FILE = [
  `output=$(mktemp /tmp/sbx-output-XXXXXXXX) || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
  '"$@" >"$output" 2>&1',
  "status=$?",
  `tail -c ${OUTPUT_TAIL_CHARACTERS * 4} "$output"`,
  'rm -f "$output"',
  'exit "$status"',
].join("\n");

/** Who runs the command: the sandbox user, or root while a build sets that user up. */
const ROOT_USER = "0:0";

/**
 * Sail's Debian base, made ready for sbx's steps: `sudo`, and the sandbox user with passwordless sudo,
 * whom the steps after it run as.
 */
const BOOTSTRAP_COMMAND = [
  "set -e",
  "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sudo libnss-myhostname && rm -rf /var/lib/apt/lists/*",
  // A Sailbox's hostname is its name, which /etc/hosts lacks, and sudo warns on every call when it
  // can't resolve it.
  "grep -q '^hosts:.*myhostname' /etc/nsswitch.conf || sed -i 's/^hosts:.*/& myhostname/' /etc/nsswitch.conf",
  `id -u ${SANDBOX_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${SANDBOX_USER}`,
  `echo '${SANDBOX_USER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${SANDBOX_USER}`,
  `chmod 440 /etc/sudoers.d/${SANDBOX_USER}`,
].join("\n");

/**
 * What a command's stream said so far. The output stays bytes until the stream ends, since a chunk
 * can end inside a character; `OUTPUT_TO_FILE` bounds it.
 */
type ExecOutcome = {
  readonly outputChunks: ReadonlyArray<Uint8Array>;
  readonly exit: Option.Option<{ readonly status: string; readonly returnCode: number }>;
  readonly error: Option.Option<{ readonly code: string; readonly message: string }>;
};

/** A Sail error event as a `ProviderError`: `unavailable` passes, anything else is the request's. */
const failureOfExecError = ({
  code,
  message,
}: {
  readonly code: string;
  readonly message: string;
}) => {
  if (code === "unavailable") {
    return failure("exec", { failure: "unavailable", retryable: true, message });
  }
  return failure("exec", { failure: "rejected", retryable: false, message });
};

/**
 * Sail Research's Sailboxes as a provider, through their HTTPS API: distilled has no Sail SDK.
 * Sailboxes are VMs whose pause keeps memory and disk, resumed in place; Sail also sleeps an idle one
 * on its own, which reads as running since the next command wakes it. Images can't be built over
 * HTTPS (only Sail's SDKs build them), so a build replays sbx's steps in a Sailbox labelled with the
 * build and saves its disk as a checkpoint, which sandboxes start from. Sailboxes are created visible
 * to the whole organization, so any of its keys can operate them. Ports are published as public
 * HTTPS listeners on `sail.box`, which carry WebSockets too.
 */
export const SailboxesClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const asProviderCall = providerCalls(
    Providers.Sailboxes,
    Context.empty(),
    configuration.callGuards,
  );
  const apiUrl = configuration.apiUrl ?? SAILBOX_API_URL;
  const authorizationOf = () => `Bearer ${Redacted.value(configuration.apiKey)}`;

  /** Sends one request with the key; a status other than 2xx is a `ProviderError`. */
  const sendToApi = (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    transientConflict = false,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, ProviderError> =>
    configuration.httpClient
      .execute(request.pipe(HttpClientRequest.setHeader("authorization", authorizationOf())))
      .pipe(
        Effect.mapError(({ message }) =>
          failure(operation, { failure: "unavailable", retryable: true, message }),
        ),
        Effect.filterOrElse(
          (response) => response.status >= 200 && response.status < 300,
          (response) =>
            response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((body) =>
                Effect.fail(failureOfAnswer(operation, response, body, transientConflict)),
              ),
            ),
        ),
      );

  const sailboxUrl = (externalId: string, path = "") =>
    `${apiUrl}/sailboxes/${encodeURIComponent(externalId)}${path}`;

  /** sbx's app, made the first time it is asked for; names are unique in an organization. */
  const appIdOf = (operation: string) =>
    sendToApi(
      operation,
      HttpClientRequest.post(`${APPS_API_URL}/apps/find`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ name: APP_NAME, mint_if_missing: true }),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, SailApp)),
      Effect.map(({ id }) => id),
    );

  const getSailbox = (operation: string, externalId: string) =>
    sendToApi(operation, HttpClientRequest.get(sailboxUrl(externalId))).pipe(
      Effect.flatMap(decoded(operation, Sailbox)),
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<Sailbox>())),
    );

  /** The organization's Sailboxes that haven't ended, with exactly `name` when it is given. */
  const listSailboxes = Effect.fnUntraced(function* (operation: string, name?: string) {
    const listed: Array<Sailbox> = [];
    let hasMore = true;
    while (hasMore) {
      const page = yield* sendToApi(
        operation,
        HttpClientRequest.get(`${apiUrl}/sailboxes`).pipe(
          HttpClientRequest.setUrlParams({
            limit: 100,
            offset: listed.length,
            exclude_status: ENDED_STATUSES,
            // Sail's default order follows activity, which moves Sailboxes between pages.
            order: "newest_created",
          }),
          (request) => {
            if (name === undefined) return request;
            return HttpClientRequest.setUrlParam(request, "name", name);
          },
        ),
      ).pipe(Effect.flatMap(decoded(operation, SailboxPage)));
      listed.push(...page.data);
      hasMore = page.has_more && page.data.length > 0;
    }
    return listed;
  });

  /** Ends a Sailbox without waiting for it; one already gone, or terminated, succeeds. */
  const terminate = (operation: string, externalId: string) =>
    sendToApi(
      operation,
      HttpClientRequest.post(sailboxUrl(externalId, "/terminate")).pipe(
        HttpClientRequest.setUrlParam("wait", "false"),
      ),
      true,
    ).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  /** Sets a Sailbox's vCPUs and memory to the size's; Sail charges for what it uses below them. */
  const setLimits = (operation: string, externalId: string, sandboxSize: SandboxSize) =>
    sendToApi(
      operation,
      HttpClientRequest.post(sailboxUrl(externalId, "/set-limits")).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          vcpu_count: SANDBOX_SIZES[sandboxSize].cpu,
          memory_limit_gib: Math.ceil(SANDBOX_SIZES[sandboxSize].memoryMegabytes / 1024),
        }),
      ),
      true,
    ).pipe(Effect.asVoid);

  /**
   * Writes the script to the command's stdin from the start, in chunks Sail takes, and closes it.
   * Offsets make a write sent again harmless; a write Sail took only part of (the command's input
   * buffer was full) goes on from where Sail stopped.
   */
  const writeStdin = Effect.fnUntraced(function* (
    externalId: string,
    execRequestId: string,
    scriptBytes: Uint8Array,
  ) {
    let acceptedThrough = 0;
    while (acceptedThrough < scriptBytes.length) {
      const end = Math.min(acceptedThrough + STDIN_CHUNK_BYTES, scriptBytes.length);
      const accepted = yield* sendToApi(
        "exec",
        // An exec id may not fit a path segment, so it goes in the query, with `-` in the path.
        HttpClientRequest.put(sailboxUrl(externalId, "/exec/-/stdin")).pipe(
          HttpClientRequest.setUrlParams({
            exec_request_id: execRequestId,
            offset: acceptedThrough,
            eof: end === scriptBytes.length,
          }),
          HttpClientRequest.bodyUint8Array(
            scriptBytes.subarray(acceptedThrough, end),
            "application/octet-stream",
          ),
        ),
      ).pipe(Effect.flatMap(decoded("exec", StdinAccepted)));
      if (accepted.accepted_through <= acceptedThrough) yield* Effect.sleep(STDIN_RETRY);
      acceptedThrough = Math.max(acceptedThrough, accepted.accepted_through);
    }
  });

  /** Folds one event of a command's stream into what it said so far. */
  const foldExecEvent = (
    externalId: string,
    scriptBytes: Uint8Array,
    execOutcome: ExecOutcome,
    execEvent: typeof ExecEvent.Type,
  ): Effect.Effect<ExecOutcome, ProviderError> => {
    switch (execEvent.type) {
      case "started":
        if (execEvent.exec_request_id === undefined) {
          return Effect.fail(
            failure("exec", {
              failure: "unknown",
              retryable: false,
              message: "Sail started the command without its exec id.",
            }),
          );
        }
        return writeStdin(externalId, execEvent.exec_request_id, scriptBytes).pipe(
          Effect.as(execOutcome),
        );
      case "stdout":
      case "stderr":
        return Effect.succeed({
          ...execOutcome,
          outputChunks: [...execOutcome.outputChunks, Buffer.from(execEvent.data ?? "", "base64")],
        });
      case "exit":
        return Effect.succeed({
          ...execOutcome,
          exit: Option.some({
            status: execEvent.status ?? "",
            returnCode: execEvent.return_code ?? -1,
          }),
        });
      case "error":
        return Effect.succeed({
          ...execOutcome,
          error: Option.some({
            code: execEvent.error_code ?? "",
            message:
              execEvent.message ?? `Sail ended the command (${execEvent.error_code ?? "error"}).`,
          }),
        });
      default:
        return Effect.succeed(execOutcome);
    }
  };

  /**
   * Runs a script with `bash -lc` as `user` and waits for it. The script reaches the command on
   * stdin once Sail has started it (`commandArguments` reads exactly its bytes), so only its length
   * is an argument. The command writes to a file, not to the stream: Sail's stream stays open while
   * anything holds the command's output, so a process it leaves running (`cmd &`) would hold it until
   * the deadline. Only the file's end leaves the Sailbox, after the command, as newline-delimited
   * JSON whose heartbeats keep a long command's connection alive.
   */
  const runCommand = Effect.fnUntraced(function* (
    externalId: string,
    script: string,
    timeout: Duration.Duration,
    user: string,
  ) {
    const scriptBytes = new TextEncoder().encode(script);
    const response = yield* sendToApi(
      "exec",
      HttpClientRequest.post(sailboxUrl(externalId, "/exec")).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          command: [
            "/bin/bash",
            "-c",
            OUTPUT_TO_FILE,
            "sbx-exec",
            ...commandArguments(script, timeout),
          ],
          open_stdin: true,
          user,
          timeout: Math.ceil(Duration.toSeconds(Duration.sum(timeout, COMMAND_DEADLINE_GRACE))),
        }),
      ),
    );
    const execOutcome = yield* response.stream.pipe(
      Stream.pipeThroughChannel(Ndjson.decodeSchema(ExecEvent)({ ignoreEmptyLines: true })),
      Stream.runFoldEffect(
        (): ExecOutcome => ({ outputChunks: [], exit: Option.none(), error: Option.none() }),
        (folded, execEvent) => foldExecEvent(externalId, scriptBytes, folded, execEvent),
      ),
      Effect.mapError((streamError) => {
        if (isProviderError(streamError)) return streamError;
        return failure("exec", {
          failure: "unavailable",
          retryable: true,
          message: `The command's output stream broke (${streamError._tag}).`,
        });
      }),
    );
    if (Option.isSome(execOutcome.error)) return yield* failureOfExecError(execOutcome.error.value);
    if (Option.isNone(execOutcome.exit)) {
      return yield* failure("exec", {
        failure: "unavailable",
        retryable: true,
        message: "The command's output stream ended before the command did.",
      });
    }
    const { status, returnCode } = execOutcome.exit.value;
    if (status === "timed_out") {
      return yield* failure("exec", {
        failure: "timeout",
        retryable: true,
        message: "Sail ended the command at its timeout.",
      });
    }
    if (isLostExecStatus(status)) {
      return yield* failure("exec", {
        failure: "unavailable",
        retryable: true,
        message: `Sail lost the command (${status}).`,
      });
    }
    return {
      exitCode: returnCode,
      outputTail: outputTailOf(Buffer.concat(execOutcome.outputChunks).toString("utf8")),
    };
  });

  const createFromCheckpoint = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly operationId: string;
    readonly image: string;
    readonly size: SandboxSize;
  }) {
    const created = yield* sendToApi(
      "create",
      HttpClientRequest.post(`${apiUrl}/sailboxes/from_checkpoint`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          checkpoint_id: input.image,
          external_id: input.operationId,
          name: sandboxNameOf(input.sandboxId),
        }),
      ),
    ).pipe(Effect.flatMap(decoded("create", Sailbox)));
    // A Sailbox that couldn't start is the operation's to read and destroy.
    if (created.status !== "failed") yield* setLimits("create", created.sailbox_id, input.size);
    return created.sailbox_id;
  });

  /** The port's public HTTPS URL, published the first time it is asked for. */
  const publishedPort = Effect.fnUntraced(function* (input: {
    readonly externalId: string;
    readonly port: number;
  }) {
    const listener = yield* sendToApi(
      "portEndpoint",
      HttpClientRequest.get(sailboxUrl(input.externalId, `/listeners/${input.port}`)),
    ).pipe(
      Effect.flatMap(decoded("portEndpoint", Listener)),
      Effect.catchIf(isNotFound, () =>
        sendToApi(
          "portEndpoint",
          HttpClientRequest.post(sailboxUrl(input.externalId, "/listeners")).pipe(
            HttpClientRequest.bodyJsonUnsafe({ guest_port: input.port, protocol: "http" }),
          ),
        ).pipe(Effect.flatMap(decoded("portEndpoint", Listener))),
      ),
    );
    if (listener.public_url === undefined) {
      return yield* failure("portEndpoint", {
        failure: "unknown",
        retryable: false,
        message: `Sail answered port ${input.port} without its URL.`,
      });
    }
    const portEndpoint: PortEndpoint = {
      origin: Redacted.make(listener.public_url),
      headers: {},
      cookies: {},
    };
    return portEndpoint;
  });

  const pause = Effect.fnUntraced(function* (externalId: string) {
    const sailbox = yield* getSailbox("pause", externalId);
    if (Option.isSome(sailbox) && sailbox.value.status === "paused") return;
    yield* sendToApi(
      "pause",
      HttpClientRequest.post(sailboxUrl(externalId, "/pause")).pipe(
        HttpClientRequest.setUrlParam("wait", "false"),
      ),
      true,
    );
  });

  const resume = Effect.fnUntraced(function* (externalId: string) {
    const resumed = yield* sendToApi(
      "resume",
      HttpClientRequest.post(sailboxUrl(externalId, "/resume")).pipe(
        HttpClientRequest.setUrlParam("wait", "false"),
      ),
      true,
    ).pipe(Effect.flatMap(decoded("resume", ResumedSailbox)));
    if (resumed.resume_state === "terminal_unavailable") {
      return yield* failure("resume", {
        failure: "rejected",
        retryable: false,
        message: resumed.error_message ?? "Sail can't resume this Sailbox.",
      });
    }
    return externalId;
  });

  const destroyLeaks = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly keep?: string;
  }) {
    const labelled = yield* listSailboxes("list", sandboxNameOf(input.sandboxId));
    yield* Effect.forEach(
      labelled.filter((sailbox) => sailbox.sailbox_id !== input.keep),
      (leak) => terminate("destroy", leak.sailbox_id),
      { discard: true },
    );
  });

  /** The checkpoints with exactly this name. */
  const checkpointsNamed = (operation: string, checkpointName: string) =>
    sendToApi(
      operation,
      HttpClientRequest.get(`${apiUrl}/sailbox-checkpoints`).pipe(
        HttpClientRequest.setUrlParam("name", checkpointName),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, CheckpointPage)),
      Effect.map((checkpointPage) => checkpointPage.data),
    );

  const deleteCheckpoint = (operation: string, checkpointId: string) =>
    sendToApi(
      operation,
      HttpClientRequest.delete(`${apiUrl}/sailbox-checkpoints/${encodeURIComponent(checkpointId)}`),
    ).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  /** Ends the Sailboxes a build started that haven't ended. */
  const terminateBuildSailboxes = Effect.fnUntraced(function* (operation: string, buildId: string) {
    const buildSailboxes = yield* listSailboxes(operation, labelledName(BUILD_LABEL, buildId));
    yield* Effect.forEach(
      buildSailboxes,
      (buildSailbox) => terminate(operation, buildSailbox.sailbox_id),
      { discard: true },
    );
  });

  /**
   * The build's Sailbox: Sail's Debian base, readied for the steps as root, for a public image, which
   * Sail can only build through its SDKs; or a Sailbox from the checkpoint of an image sbx built.
   */
  const startBuildSailbox = Effect.fnUntraced(function* (input: {
    readonly buildId: string;
    readonly from: ImageSource;
    readonly size: SandboxSize;
    readonly log: (text: string) => Effect.Effect<void>;
  }) {
    const name = labelledName(BUILD_LABEL, input.buildId);
    if (ImageSource.$is("BuiltImage")(input.from)) {
      const fromCheckpoint = yield* sendToApi(
        "buildImage",
        HttpClientRequest.post(`${apiUrl}/sailboxes/from_checkpoint`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            checkpoint_id: input.from.reference,
            name,
            max_lifetime_seconds: BUILD_SAILBOX_LIFETIME_SECONDS,
          }),
        ),
      ).pipe(Effect.flatMap(decoded("buildImage", Sailbox)));
      return fromCheckpoint;
    }
    yield* input.log(
      `Sail starts from its Debian base; it builds ${input.from.image} only through its SDKs.\n`,
    );
    const appId = yield* appIdOf("buildImage");
    return yield* sendToApi(
      "buildImage",
      HttpClientRequest.post(`${apiUrl}/sailboxes`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          app_id: appId,
          name,
          image: { base: "BASE_IMAGE_DEBIAN" },
          vcpu_count: SANDBOX_SIZES[input.size].cpu,
          memory_limit_gib: Math.ceil(SANDBOX_SIZES[input.size].memoryMegabytes / 1024),
          max_lifetime_seconds: BUILD_SAILBOX_LIFETIME_SECONDS,
          visibility: "org",
        }),
      ),
    ).pipe(Effect.flatMap(decoded("buildImage", Sailbox)));
  });

  /**
   * Replays the steps in a Sailbox labelled with the build and saves its disk as a checkpoint named
   * after the build, without memory, so sandboxes boot from it fresh. A retry first looks for the
   * checkpoint an earlier attempt saved, and otherwise starts over. The build's Sailboxes are ended
   * however it ends.
   */
  const buildInSailbox = Effect.fnUntraced(
    function* (input: {
      readonly buildId: string;
      readonly name: string;
      readonly from: ImageSource;
      readonly steps: ReadonlyArray<ImageStep>;
      readonly size: SandboxSize;
      readonly log: (text: string) => Effect.Effect<void>;
    }) {
      const checkpointName = buildCheckpointNameOf(input.name, input.buildId);
      const [saved] = yield* checkpointsNamed("buildImage", checkpointName);
      if (saved !== undefined) {
        return ImageBuild.cases.Built.make({ reference: saved.checkpoint_id });
      }
      // A build that was cut off (a crash, a deadline) may have left its Sailbox behind.
      yield* terminateBuildSailboxes("buildImage", input.buildId);
      const buildSailbox = yield* startBuildSailbox(input);
      yield* input.log(`Sailbox ${buildSailbox.sailbox_id}\n`);
      if (buildSailbox.status !== "running") {
        return yield* failure("buildImage", {
          failure: "unavailable",
          retryable: true,
          message: `The build's Sailbox is ${buildSailbox.status}.`,
        });
      }
      const timeout = Duration.minutes(BUILD_TIMEOUT_MINUTES);
      if (ImageSource.$is("PublicImage")(input.from)) {
        const bootstrap = yield* runCommand(
          buildSailbox.sailbox_id,
          commandScript({ command: BOOTSTRAP_COMMAND }),
          timeout,
          ROOT_USER,
        );
        yield* input.log(bootstrap.outputTail);
        if (bootstrap.exitCode !== 0) {
          return ImageBuild.cases.BuildFailed.make({
            message: `Setting up ${SANDBOX_USER} exited with ${bootstrap.exitCode}.`,
          });
        }
      }
      const stepFailure = yield* replayImageSteps(
        input.steps,
        (command, cwd) =>
          runCommand(
            buildSailbox.sailbox_id,
            commandScript({ command, cwd }),
            timeout,
            SANDBOX_USER,
          ),
        input.log,
      );
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* input.log(`▸ saving checkpoint ${checkpointName}\n`);
      const checkpoint = yield* sendToApi(
        "buildImage",
        HttpClientRequest.post(sailboxUrl(buildSailbox.sailbox_id, "/checkpoint")).pipe(
          // Sail refuses a key sent again on another path, and a retry checkpoints a new Sailbox.
          HttpClientRequest.setHeader(
            "idempotency-key",
            `${input.buildId}:${buildSailbox.sailbox_id}`,
          ),
          HttpClientRequest.bodyJsonUnsafe({
            name: checkpointName,
            include_memory: false,
            ttl_seconds: CHECKPOINT_TTL_SECONDS,
          }),
        ),
      ).pipe(Effect.flatMap(decoded("buildImage", SailCheckpoint)));
      return ImageBuild.cases.Built.make({ reference: checkpoint.checkpoint_id });
    },
    (build, input) =>
      build.pipe(
        Effect.ensuring(terminateBuildSailboxes("buildImage", input.buildId).pipe(Effect.ignore)),
      ),
  );

  const discardBuild = Effect.fnUntraced(function* (input: {
    readonly buildId: string;
    readonly name: string;
  }) {
    yield* terminateBuildSailboxes("discardBuild", input.buildId);
    const checkpoints = yield* checkpointsNamed(
      "discardBuild",
      buildCheckpointNameOf(input.name, input.buildId),
    );
    yield* Effect.forEach(
      checkpoints,
      (checkpoint) => deleteCheckpoint("discardBuild", checkpoint.checkpoint_id),
      { discard: true },
    );
  });

  return {
    providerId: Providers.Sailboxes,

    webhooks: Option.none(),

    // `external_id` keeps one live Sailbox per operation in sbx's app (the checkpoint's): a retried
    // create gets the Sailbox the first started, even one still starting. Sail holds the request
    // until the Sailbox is up.
    create: (input) => createFromCheckpoint(input).pipe(asProviderCall("create", CREATE_TIMEOUT)),

    state: (externalId) =>
      getSailbox("state", externalId).pipe(
        Effect.map(Option.flatMap(stateOf)),
        asProviderCall("state"),
      ),

    // A pause keeps memory and disk, and only a resume ends it: traffic and commands don't.
    pause: (externalId) => pause(externalId).pipe(asProviderCall("pause")),

    // Sail resumes in place; resuming a running Sailbox answers `already_running`.
    resume: ({ externalId }) => resume(externalId).pipe(asProviderCall("resume")),

    destroy: (externalId) => terminate("destroy", externalId).pipe(asProviderCall("destroy")),

    destroyLeaks: (input) => destroyLeaks(input).pipe(asProviderCall("destroyLeaks")),

    labelledSandboxes: listSailboxes("list").pipe(
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((sailbox) =>
          Option.match(labelValueOf(SANDBOX_LABEL, sailbox.name), {
            onNone: () => [],
            onSome: (sandboxId) => [{ sandboxId, externalId: sailbox.sailbox_id }],
          }),
        ),
      ),
    ),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand(externalId, commandScript({ command, cwd, env }), timeout, SANDBOX_USER).pipe(
        asProviderCall("exec", timeout),
      ),

    buildImage: (input) =>
      buildInSailbox(input).pipe(
        asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
      ),

    discardBuild: (input) => discardBuild(input).pipe(asProviderCall("discardBuild")),

    deleteImage: (reference) =>
      deleteCheckpoint("deleteImage", reference).pipe(asProviderCall("deleteImage")),

    // An HTTP listener is public: Sail gates one only by source address or the calling Sailbox's
    // app, never by a credential. sbx's own ports guard themselves with the sandbox's token.
    portEndpoint: (input) => publishedPort(input).pipe(asProviderCall("portEndpoint")),

    isPortClosed: isSailboxPortClosed,

    reservedPorts: SAILBOX_PORTS,

    checkKey: sendToApi(
      "checkKey",
      HttpClientRequest.get(`${apiUrl}/sailboxes`).pipe(
        HttpClientRequest.setUrlParam("limit", "1"),
      ),
    ).pipe(Effect.asVoid, asProviderCall("checkKey")),
  };
};
