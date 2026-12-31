import * as Crypto from "node:crypto";

import {
  Providers,
  SANDBOX_HOME,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type OperationId,
  type SandboxId,
  type SandboxSize,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import { type ImageStep, replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  type CommandResult,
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
  startingPhaseOf,
} from "../ProviderClient.ts";
import {
  cleanupCommand,
  commandArguments,
  commandScript,
  INCOMPLETE_SCRIPT_EXIT_CODE,
} from "../shell.ts";

const DEFAULT_API_URL = "https://api.instabox.sh";

/** Instabox can sign webhooks, but sbx reads a machine's state instead. */
export const INSTABOX_WEBHOOK_SETUP = WebhookSetups.Unsupported;

const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

/** A delete names what it deletes, or Instabox refuses it (`delete_confirmation_required`). */
const CONFIRM_DELETE_HEADER = "x-confirm-delete";

/**
 * What a base image's build starts from: Instabox starts machines only from its templates or a
 * snapshot, and this one is open to every plan.
 */
const BUILD_TEMPLATE = "agent-browser";

/** A backstop: Instabox deletes a build's machine by itself once a build can't be running any more. */
const BUILD_MACHINE_LIFETIME_SECONDS = (BUILD_TIMEOUT_MINUTES + 10) * 60;

/** How long one read of an operation asks Instabox to hold until it changes (at most 30s). */
const OPERATION_WAIT = "25s";

/** How often a build looks whether its snapshot is saved. */
const SNAPSHOT_POLL = Duration.seconds(2);

const LIST_PAGE_SIZE = 100;

/**
 * The longest command one exec call runs; a longer one runs as a job in the machine. A quiet exec
 * call can be closed by a proxy or NAT on the way at about 270 s, so a call stays under that.
 */
const LONGEST_EXEC_SECONDS = 240;

/** What an exec call adds to the command's deadline: the VM's own grace (30 s) and a margin. */
const EXEC_CALL_MARGIN_SECONDS = 45;

/** The exec calls that start, read and remove a job, which end at once. */
const JOB_CALL_SECONDS = 30;

/** How often `exec` looks whether a job has ended. */
const JOB_POLL = Duration.seconds(2);

/** How much of a command's output leaves the machine, from its end. */
const OUTPUT_TAIL_BYTES = OUTPUT_TAIL_CHARACTERS * 4;

/**
 * Every command runs in the sandbox user's home with it as HOME, as on every provider: Instabox
 * logs the user in at `/data/home`.
 */
const IN_SANDBOX_HOME = ["env", "-C", SANDBOX_HOME, `HOME=${SANDBOX_HOME}`];

/**
 * Runs its arguments with stderr folded in and only the end of the output kept: Instabox answers
 * the first MiB of a command's output, not its last.
 */
const TAILED = [
  "bash",
  "-c",
  `"$@" 2>&1 | tail -c ${OUTPUT_TAIL_BYTES}; exit "\${PIPESTATUS[0]}"`,
  "sbx-command",
];

/**
 * Starts a command as a job that outlives the exec call, in its own session: the script, on stdin,
 * goes to a file that is opened and deleted before the command starts, and the job writes its output
 * and then its exit code to its directory.
 */
const JOB_LAUNCHER = [
  `umask 077 && mkdir "$1" && cat >"$1/script" && exec 3<"$1/script" && rm -f "$1/script" || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
  'directory="$1"',
  "shift",
  `setsid bash -c '"$@" <&3 3<&- >"$0/output" 2>&1; echo "$?" >"$0/exit.partial" && mv "$0/exit.partial" "$0/exit"' "$directory" "$@" </dev/null >/dev/null 2>&1 &`,
  'echo "$!" >"$directory/pid"',
].join("\n");

/** `running`, or `exit <code>` once the job ended, then the end of its output; `missing` when its directory is gone. */
const JOB_READER = [
  'if [ -f "$1/exit" ]; then echo "exit $(cat "$1/exit")"',
  'elif [ -d "$1" ]; then echo running',
  "else echo missing; exit; fi",
  `tail -c ${OUTPUT_TAIL_BYTES} "$1/output" 2>/dev/null || true`,
].join("\n");

/**
 * Ends every process of a job's session, if it still runs, and removes its directory. A session,
 * not a process group: `timeout` moves itself and the command into a group of their own. Without
 * `pkill`, the session is read from `/proc`.
 */
const JOB_REMOVER = [
  'session="$(cat "$1/pid" 2>/dev/null)"',
  'if [ -n "$session" ] && command -v pkill >/dev/null; then pkill -TERM -s "$session"',
  'elif [ -n "$session" ]; then for stat in /proc/[0-9]*/stat; do fields="$(cat "$stat" 2>/dev/null)" || continue; read -r _ _ _ process_session _ <<<"${fields##*) }"; if [ "$process_session" = "$session" ]; then process="${stat#/proc/}"; kill -TERM "${process%/stat}" 2>/dev/null; fi; done; fi',
  'rm -rf "$1"',
].join("\n");

const JOB_RUNNING = "running\n";

const JOB_ENDED = /^exit (\d+)\n/u;

/**
 * Where a private port's token is kept in the machine: Instabox answers it only to the publish that
 * made it. Anyone in the machine can publish its ports anyway, so the token tells them nothing new.
 */
const PORT_TOKENS_DIRECTORY = "/run/sbx-port-tokens";

const PORT_COMMAND_TIMEOUT = Duration.seconds(30);

/** A private port lets in a request with this cookie, set to its token. */
const PORT_AUTH_COOKIE = "__Host-instabox_port_auth";

const PORT_TOKEN_RECORD = /^(\S+) (\S+)$/u;

/**
 * Where a port's lock is held while sbx publishes it and keeps its token, so two resolutions of
 * one port don't both publish or rotate it. Readable by the machine's user, which waits for it.
 */
const PORT_LOCKS_DIRECTORY = "/run/sbx-port-locks";

/** How long a resolution waits for another one's lock on the port. */
const PORT_LOCK_WAIT_SECONDS = 20;

/** A backstop: the lock is let go after this long even if sbx never releases it. */
const PORT_LEASE_SECONDS = 45;

const PORT_LOCK_COMMAND_TIMEOUT = Duration.seconds(PORT_LOCK_WAIT_SECONDS + 10);

/** Publishing a port may wait for another resolution's lock first. */
const PORT_ENDPOINT_TIMEOUT = Duration.seconds(90);

/** Instabox's own ports in a machine: the desktop (VNC) and Orca's. */
const INSTABOX_PORTS = [5901, 6768];

/**
 * Instabox answers 502 when nothing listens on the port; its docs give no fixed words for that
 * page, so the status alone says it.
 */
const isInstaboxPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: [] }]);

const MachineState = Schema.Literals([
  "creating",
  "starting",
  "running",
  "stopping",
  "stopped",
  "suspending",
  "suspended",
  "resuming",
  "deleting",
  "deleted",
  "error",
]);

/** A stopped machine starts again like a paused one, so both read as `paused`. */
const MACHINE_STATES: {
  readonly [State in typeof MachineState.Type]: Option.Option<ProviderSandboxState>;
} = {
  creating: Option.some(ProviderSandboxStates.Starting),
  starting: Option.some(ProviderSandboxStates.Starting),
  resuming: Option.some(ProviderSandboxStates.Starting),
  running: Option.some(ProviderSandboxStates.Running),
  stopping: Option.some(ProviderSandboxStates.Pausing),
  suspending: Option.some(ProviderSandboxStates.Pausing),
  stopped: Option.some(ProviderSandboxStates.Paused),
  suspended: Option.some(ProviderSandboxStates.Paused),
  error: Option.some(ProviderSandboxStates.Failed),
  deleting: Option.none(),
  deleted: Option.none(),
};

const isGone = Schema.is(MachineState.pick(["deleting", "deleted"]));

/** A machine that is pausing or paused, or stopping or stopped, needs no pause. */
const isPauseUnderway = Schema.is(
  MachineState.pick(["stopping", "stopped", "suspending", "suspended"]),
);

const isRunningOrComing = Schema.is(
  MachineState.pick(["creating", "starting", "resuming", "running"]),
);

const Machine = Schema.Struct({
  id: Schema.String,
  state: MachineState,
  spec: Schema.Struct({ vcpus: Schema.Int, memMiB: Schema.Int }),
  runtime: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ ready: Schema.optionalKey(Schema.Boolean) })),
  ),
  metadata: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
});
type Machine = typeof Machine.Type;

const MachineList = Schema.Struct({
  machines: Schema.Array(Machine),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Instabox's error: a `code`, a message, and whether the same request may work later. */
const InstaboxErrorDetails = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  retryable: Schema.optionalKey(Schema.Boolean),
  /** With `operation_conflict`: the operation that runs on the machine. */
  operationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type InstaboxErrorDetails = typeof InstaboxErrorDetails.Type;

/** A change to a machine: Instabox answers it at once and does it in the background. */
const MachineOperation = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  type: Schema.String,
  state: Schema.Literals(["queued", "running", "succeeded", "failed"]),
  error: Schema.optionalKey(Schema.NullOr(InstaboxErrorDetails)),
});
type MachineOperation = typeof MachineOperation.Type;

/** What a create sends: a template or a snapshot to start from, and the rest. */
const MachineRequest = Schema.Struct({
  templateId: Schema.optionalKey(Schema.String),
  guestUser: Schema.optionalKey(Schema.String),
  snapshotId: Schema.optionalKey(Schema.String),
  desiredState: Schema.optionalKey(Schema.Literals(["running", "stopped"])),
  metadata: Schema.Record(Schema.String, Schema.String),
  deleteAfterSeconds: Schema.optionalKey(Schema.Int),
  failFast: Schema.optionalKey(Schema.Boolean),
});
type MachineRequest = typeof MachineRequest.Type;

/** A start of a stopped machine, at another size when it names one. */
const StartRequest = Schema.Struct({
  vcpus: Schema.optionalKey(Schema.Int),
  memMiB: Schema.optionalKey(Schema.Int),
});

const CommandAnswer = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.Int,
});

const Snapshot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["pending", "ready", "failed"]),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const SnapshotList = Schema.Struct({ snapshots: Schema.Array(Snapshot) });

const PublishedPort = Schema.Struct({
  id: Schema.String,
  port: Schema.Int,
  url: Schema.String,
  access: Schema.Literals(["public", "private"]),
  token: Schema.optionalKey(Schema.String),
});

const PublishedPortList = Schema.Struct({ ports: Schema.Array(PublishedPort) });

const ErrorAnswer = Schema.Struct({ error: InstaboxErrorDetails });
const decodeErrorAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorAnswer));

/**
 * A 403 with one of these is about the key: a key can't gain scopes, and a disabled account's key
 * reaches nothing. Any other 403 refuses the request: a plan's limit, or `permission_denied` for
 * what the key's owner may not do.
 */
const isKeyRefusal = Schema.is(
  Schema.Literals(["missing_scope", "insufficient_scope", "account_disabled"]),
);

class CommandLost extends Schema.TaggedError<CommandLost>()("CommandLost", {
  message: Schema.String,
}) {}

class PortNotPublished extends Schema.TaggedError<PortNotPublished>()("PortNotPublished", {
  message: Schema.String,
}) {}

const failure = (
  operation: string,
  failureDetails: Pick<ProviderError, "failure" | "retryable" | "message">,
) => new ProviderError({ providerId: Providers.Instabox, operation, ...failureDetails });

/** The operation that a 409 `operation_conflict` says runs on the machine, when it names one. */
const conflictingOperationOf = (
  status: number | undefined,
  errorDetails: InstaboxErrorDetails | undefined,
) => {
  if (status !== 409 || errorDetails?.code !== "operation_conflict") return Option.none<string>();
  return Option.fromNullishOr(errorDetails.operationId).pipe(
    Option.filter((operationId) => operationId !== ""),
  );
};

/**
 * Instabox's error, with its own message, from an answer's `status` or from a failed operation
 * (no status). Its `retryable` decides; without one, a 429 or a 5xx may work later.
 */
const failureOfError = (
  operation: string,
  status: number | undefined,
  errorDetails: InstaboxErrorDetails | undefined,
  fallbackMessage: string,
) => {
  const code = errorDetails?.code ?? "";
  const message = errorDetails?.message ?? fallbackMessage;
  const transient = status === 429 || (status !== undefined && status >= 500);
  // Another operation runs on the machine: the same request may work once it ends.
  const conflicting = Option.isSome(conflictingOperationOf(status, errorDetails));
  const retryable = conflicting || (errorDetails?.retryable ?? transient);
  if (status === 401 || (status === 403 && isKeyRefusal(code))) {
    return failure(operation, { failure: "unauthorized", retryable: false, message });
  }
  if (status === 404)
    return failure(operation, { failure: "not-found", retryable: false, message });
  if (status === 402 || code === "quota_exceeded" || (status === 429 && !retryable)) {
    return failure(operation, { failure: "quota", retryable, message });
  }
  if (retryable && (transient || status === undefined)) {
    return failure(operation, { failure: "unavailable", retryable: true, message });
  }
  return failure(operation, { failure: "rejected", retryable, message });
};

const failureOfAnswer = (operation: string, status: number, body: string) => {
  let fallbackMessage = body.slice(0, 500);
  if (fallbackMessage === "") fallbackMessage = `HTTP ${status}`;
  return failureOfError(
    operation,
    status,
    Option.getOrUndefined(decodeErrorAnswer(body))?.error,
    fallbackMessage,
  );
};

const operationFailure = (operation: string, failedMachineOperation: MachineOperation) =>
  failureOfError(
    operation,
    undefined,
    failedMachineOperation.error ?? undefined,
    `Instabox's ${failedMachineOperation.type} failed and gave no reason.`,
  );

const isSuccessful = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300;

const bodyOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(Effect.orElseSucceed(() => ""));

const decoded =
  <A, I>(operation: string, answer: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(answer)(response).pipe(
      Effect.mapError(() =>
        failure(operation, {
          failure: "unknown",
          retryable: false,
          message: "Instabox answered in a shape sbx doesn't know.",
        }),
      ),
    );

const isNotFound = (providerError: ProviderError) => providerError.failure === "not-found";

/** `starting` until a running machine passes Instabox's checks and takes commands. */
const stateOf = (machine: Machine) => {
  if (machine.state === "running" && machine.runtime?.ready !== true) {
    return Option.some(ProviderSandboxStates.Starting);
  }
  return MACHINE_STATES[machine.state];
};

const snapshotNameOf = (name: string, buildId: string) => `${name}-${buildId}`;

const portTokenFileOf = (port: number) => `${PORT_TOKENS_DIRECTORY}/${port}`;

/** Instabox answers a port without a URL when its server is set up without one. */
const portEndpointOf = (port: number, url: string, token: string) => {
  if (!URL.canParse(url)) {
    return Effect.fail(
      failure("portEndpoint", {
        failure: "rejected",
        retryable: false,
        message: `Instabox published port ${port} without a URL it can be reached at.`,
      }),
    );
  }
  const endpoint: PortEndpoint = {
    origin: Redacted.make(new URL(url).origin),
    headers: {},
    cookies: { [PORT_AUTH_COOKIE]: Redacted.make(token) },
  };
  return Effect.succeed(endpoint);
};

/** The port's publication, and its token when sbx keeps the token of that publication. */
const currentPublicationOf = (
  publishedPorts: typeof PublishedPortList.Type,
  port: number,
  storedToken: Option.Option<{ readonly publicationId: string; readonly token: string }>,
) => {
  const publication = publishedPorts.ports.find((publishedPort) => publishedPort.port === port);
  if (
    publication?.access === "private" &&
    Option.isSome(storedToken) &&
    storedToken.value.publicationId === publication.id
  ) {
    return {
      publication,
      current: Option.some({ url: publication.url, token: storedToken.value.token }),
    };
  }
  return { publication, current: Option.none<{ url: string; token: string }>() };
};

/** The last line a command printed, where a script prints what it read. */
const lastLineOf = (output: string) => output.trim().split("\n").at(-1) ?? "";

const portTokenRecordOf = (output: string) => {
  const record = PORT_TOKEN_RECORD.exec(lastLineOf(output));
  if (record === null) return Option.none();
  return Option.some({ publicationId: record[1] ?? "", token: record[2] ?? "" });
};

const portLeaseOf = (port: number) => `${PORT_LOCKS_DIRECTORY}/${port}.$SBX_PORT_LEASE`;

/**
 * Takes the port's lock, held by a process of its own until sbx releases it or the lease ends,
 * then prints the token sbx keeps for the port, if any.
 */
const portLockCommandOf = (port: number) =>
  [
    `sudo install -d -m 755 ${PORT_LOCKS_DIRECTORY}`,
    `lease="${portLeaseOf(port)}"`,
    `setsid -f sudo -n flock -w ${PORT_LOCK_WAIT_SECONDS} ${PORT_LOCKS_DIRECTORY}/${port}.lock sh -c 'touch "$1.held"; i=0; while [ ! -e "$1.release" ] && [ "$i" -lt ${PORT_LEASE_SECONDS * 10} ]; do sleep 0.1; i=$((i + 1)); done; rm -f "$1.held" "$1.release"' sbx-port-lock "$lease" </dev/null >/dev/null 2>&1`,
    "i=0",
    `until [ -e "$lease.held" ]; do i=$((i + 1)); if [ "$i" -gt ${(PORT_LOCK_WAIT_SECONDS + 5) * 10} ]; then echo "Port ${port}'s lock is still held by another resolution."; exit 75; fi; sleep 0.1; done`,
    `sudo cat ${portTokenFileOf(port)} 2>/dev/null || true`,
  ].join("\n");

/** Lets go of the port's lock, if this lease still holds it. */
const portUnlockCommandOf = (port: number) =>
  `lease="${portLeaseOf(port)}"; if [ -e "$lease.held" ]; then sudo touch "$lease.release"; fi`;

/**
 * Instabox's REST API, called directly: distilled has no SDK for it. A pause suspends the machine
 * with its memory, and a resume continues it under the same id. A create's idempotency key is its
 * operation id, so a retried create gets the first one's machine; it is created stopped and started
 * at the sandbox's size, since a snapshot fixes the size of a create. Instabox can't build images: a
 * build replays the steps in a machine labelled with it and saves that as a snapshot.
 */
export const InstaboxClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const asProviderCall = providerCalls(
    Providers.Instabox,
    Context.empty(),
    configuration.callGuards,
  );
  const baseUrl = configuration.apiUrl ?? DEFAULT_API_URL;

  /** Sends one request with the key, answering whatever status it gets. */
  const answerOf = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    configuration.httpClient
      .execute(HttpClientRequest.bearerToken(request, configuration.apiKey))
      .pipe(
        Effect.mapError(({ message }) =>
          failure(operation, { failure: "unavailable", retryable: true, message }),
        ),
      );

  /** Sends one request with the key; a status other than 2xx is a `ProviderError`. */
  const send = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    answerOf(operation, request).pipe(
      Effect.filterOrElse(isSuccessful, (response) =>
        bodyOf(response).pipe(
          Effect.flatMap((body) => Effect.fail(failureOfAnswer(operation, response.status, body))),
        ),
      ),
    );

  const machineOf = (operation: string, externalId: string) =>
    send(operation, HttpClientRequest.get(`${baseUrl}/v1/machines/${externalId}`)).pipe(
      Effect.flatMap(decoded(operation, Machine)),
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeedNone),
    );

  /** Every machine, or those with a label (`key:value`). */
  const listMachines = Effect.fnUntraced(function* (
    operation: string,
    labelFilter: string | undefined,
  ) {
    const machines: Array<Machine> = [];
    let cursor: string | null = null;
    do {
      let request = HttpClientRequest.get(`${baseUrl}/v1/machines`).pipe(
        HttpClientRequest.setUrlParam("limit", String(LIST_PAGE_SIZE)),
      );
      if (labelFilter !== undefined) {
        request = HttpClientRequest.setUrlParam(request, "metadata", labelFilter);
      }
      if (cursor !== null) request = HttpClientRequest.setUrlParam(request, "cursor", cursor);
      const page = yield* send(operation, request).pipe(
        Effect.flatMap(decoded(operation, MachineList)),
      );
      machines.push(...page.machines);
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
    return machines;
  });

  const createMachine = (
    operation: string,
    idempotencyKey: string,
    machineRequest: MachineRequest,
  ) =>
    HttpClientRequest.post(`${baseUrl}/v1/machines`).pipe(
      HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, idempotencyKey),
      // Without a host with room, Instabox refuses the create at once and keeps no key, instead of
      // an operation that fails and whose failure the key would replay.
      HttpClientRequest.schemaBodyJson(MachineRequest)({ ...machineRequest, failFast: true }),
      Effect.orDie,
      Effect.flatMap((request) => send(operation, request)),
      Effect.flatMap(decoded(operation, MachineOperation)),
    );

  /** Waits for an operation to end, holding each read open until it changes. */
  const operationEnd = (operation: string, operationId: string) =>
    send(
      operation,
      HttpClientRequest.get(`${baseUrl}/v1/operations/${operationId}`).pipe(
        HttpClientRequest.setUrlParam("wait", OPERATION_WAIT),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, MachineOperation)),
      Effect.repeat({
        // oxlint-disable-next-line sbx/no-provider-state-polling -- an Instabox operation is the provider's job for one request, not a VM's state: a create waits for its own before the start, and a change waits out a conflicting one before it is sent again
        until: (read) => read.state === "succeeded" || read.state === "failed",
      }),
    );

  /** Waits for an operation to succeed. */
  const untilDone = Effect.fnUntraced(function* (
    operation: string,
    machineOperation: MachineOperation,
  ) {
    const done = yield* operationEnd(operation, machineOperation.id);
    if (done.state === "failed") return yield* operationFailure(operation, done);
    return done;
  });

  /**
   * Sends a change to a machine. One refused because another operation runs on the machine waits
   * for that operation to end, then is sent once more, under a new key from `requestOf`.
   */
  const sendChange = Effect.fnUntraced(function* (
    operation: string,
    requestOf: () => HttpClientRequest.HttpClientRequest,
  ) {
    const response = yield* answerOf(operation, requestOf());
    if (isSuccessful(response)) return response;
    const body = yield* bodyOf(response);
    const conflictingOperation = conflictingOperationOf(
      response.status,
      Option.getOrUndefined(decodeErrorAnswer(body))?.error,
    );
    if (Option.isNone(conflictingOperation)) {
      return yield* failureOfAnswer(operation, response.status, body);
    }
    yield* operationEnd(operation, conflictingOperation.value);
    return yield* send(operation, requestOf());
  });

  /** Asks for a lifecycle change; each is its own request, so its key is new. */
  const changeMachine = (
    operation: string,
    externalId: string,
    lifecycleAction: "start" | "stop" | "suspend" | "resume",
  ) =>
    sendChange(operation, () =>
      HttpClientRequest.post(`${baseUrl}/v1/machines/${externalId}/${lifecycleAction}`).pipe(
        HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, Crypto.randomUUID()),
        HttpClientRequest.bodyJsonUnsafe({}),
      ),
    ).pipe(Effect.flatMap(decoded(operation, MachineOperation)));

  /**
   * Starts a stopped machine at `size`: a create from a snapshot takes the snapshot's size, so a
   * machine is created stopped and sized by its start. One that left `stopped` was started by an
   * earlier try. The key names the body, so a retry joins the start it repeats.
   */
  const startAtSize = Effect.fnUntraced(function* (
    operation: string,
    externalId: string,
    keyPrefix: string,
    sandboxSize: SandboxSize,
  ) {
    const machine = yield* machineOf(operation, externalId);
    if (Option.isNone(machine)) {
      return yield* failure(operation, {
        failure: "not-found",
        retryable: false,
        message: `Instabox has no machine ${externalId} to start.`,
      });
    }
    if (machine.value.state !== "stopped") return Option.none();
    const { cpu, memoryMegabytes } = SANDBOX_SIZES[sandboxSize];
    let startRequest: typeof StartRequest.Type = {};
    let idempotencyKey = `${keyPrefix}-start`;
    if (machine.value.spec.vcpus !== cpu || machine.value.spec.memMiB !== memoryMegabytes) {
      startRequest = { vcpus: cpu, memMiB: memoryMegabytes };
      idempotencyKey = `${keyPrefix}-start-${cpu}-${memoryMegabytes}`;
    }
    const starting = yield* HttpClientRequest.post(
      `${baseUrl}/v1/machines/${externalId}/start`,
    ).pipe(
      HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, idempotencyKey),
      HttpClientRequest.schemaBodyJson(StartRequest)(startRequest),
      Effect.orDie,
      Effect.flatMap((request) => send(operation, request)),
      Effect.flatMap(decoded(operation, MachineOperation)),
    );
    return Option.some(starting);
  });

  /** Creates a machine stopped, waits for the create, then starts it at `size`. */
  const createAtSize = Effect.fnUntraced(function* (
    operation: string,
    idempotencyKey: string,
    machineRequest: MachineRequest,
    sandboxSize: SandboxSize,
  ) {
    const creating = yield* createMachine(operation, idempotencyKey, {
      ...machineRequest,
      desiredState: "stopped",
    });
    const created = yield* operationEnd(operation, creating.id);
    if (created.state === "failed") {
      // The same key would only replay this failure.
      const { failure: createFailure, message } = operationFailure(operation, created);
      return yield* failure(operation, { failure: createFailure, retryable: false, message });
    }
    const starting = yield* startAtSize(operation, creating.machineId, idempotencyKey, sandboxSize);
    return { machineId: creating.machineId, starting };
  });

  const deleteMachine = Effect.fnUntraced(function* (operation: string, externalId: string) {
    const machine = yield* machineOf(operation, externalId);
    if (Option.isNone(machine) || isGone(machine.value.state)) return;
    yield* sendChange(operation, () =>
      HttpClientRequest.delete(`${baseUrl}/v1/machines/${externalId}`).pipe(
        HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, Crypto.randomUUID()),
        HttpClientRequest.setHeader(CONFIRM_DELETE_HEADER, externalId),
      ),
    ).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );
  });

  const destroyLabelled = Effect.fnUntraced(function* (
    operation: string,
    labelFilter: string,
    keep: string | undefined,
  ) {
    const labelled = yield* listMachines(operation, labelFilter);
    yield* Effect.forEach(
      labelled.filter((machine) => machine.id !== keep && !isGone(machine.state)),
      (machine) => deleteMachine(operation, machine.id),
      { discard: true },
    );
  });

  const runArgv = (
    operation: string,
    externalId: string,
    commandRequest: {
      readonly argv: ReadonlyArray<string>;
      readonly stdin?: string;
      readonly timeoutSeconds: number;
    },
  ) =>
    send(
      operation,
      // Instabox keeps a command's output in the machine's history unless told not to, and sbx
      // redacts what a command prints only after it answers.
      HttpClientRequest.post(`${baseUrl}/v1/machines/${externalId}/exec`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ ...commandRequest, noHistory: true }),
      ),
    ).pipe(Effect.flatMap(decoded(operation, CommandAnswer)));

  /**
   * A command longer than one exec call runs as a job in the machine, read every `JOB_POLL` until it
   * ends; ending the call ends the job.
   */
  const runJob = Effect.fnUntraced(
    function* (
      operation: string,
      externalId: string,
      directory: string,
      script: string,
      timeout: Duration.Duration,
      onOutput?: (outputTail: string) => void,
    ) {
      const launched = yield* runArgv(operation, externalId, {
        argv: [
          "bash",
          "-c",
          JOB_LAUNCHER,
          "sbx-job",
          directory,
          ...IN_SANDBOX_HOME,
          ...commandArguments(script, timeout),
        ],
        stdin: script,
        timeoutSeconds: JOB_CALL_SECONDS,
      });
      if (launched.exitCode !== 0) {
        return yield* new CommandLost({
          message: `The command couldn't start in the machine (exit ${launched.exitCode}).`,
        });
      }
      const jobRead = yield* runArgv(operation, externalId, {
        argv: ["bash", "-c", JOB_READER, "sbx-job", directory],
        timeoutSeconds: JOB_CALL_SECONDS,
      }).pipe(
        Effect.retry({ times: 5, while: (providerError) => providerError.retryable }),
        Effect.tap((read) =>
          Effect.sync(() => {
            if (!read.stdout.startsWith(JOB_RUNNING)) return;
            onOutput?.(outputTailOf(read.stdout.slice(JOB_RUNNING.length)));
          }),
        ),
        Effect.repeat({
          schedule: Schedule.spaced(JOB_POLL),
          // oxlint-disable-next-line sbx/no-provider-state-polling -- a command's job in the VM, not the VM's state
          until: (read) => !read.stdout.startsWith(JOB_RUNNING),
        }),
      );
      const ended = JOB_ENDED.exec(jobRead.stdout);
      if (ended === null) {
        return yield* new CommandLost({
          message: "The command's job is gone from the machine: it restarted while the job ran.",
        });
      }
      const commandResult: CommandResult = {
        exitCode: Number(ended[1]),
        outputTail: outputTailOf(jobRead.stdout.slice(ended[0].length)),
      };
      return commandResult;
    },
    (job, operation, externalId, directory) =>
      job.pipe(
        Effect.ensuring(
          cleanupCommand(
            runArgv(operation, externalId, {
              argv: ["bash", "-c", JOB_REMOVER, "sbx-job", directory],
              timeoutSeconds: JOB_CALL_SECONDS,
            }),
          ),
        ),
      ),
  );

  /**
   * Runs a script as the machine's user. The script goes in on stdin, read by `commandArguments`,
   * so no secret is in the call's arguments.
   */
  const runCommand = Effect.fnUntraced(function* (
    operation: string,
    externalId: string,
    script: string,
    timeout: Duration.Duration,
    onOutput?: (outputTail: string) => void,
  ) {
    const callSeconds = Math.ceil(Duration.toSeconds(timeout)) + EXEC_CALL_MARGIN_SECONDS;
    if (callSeconds > LONGEST_EXEC_SECONDS) {
      return yield* runJob(
        operation,
        externalId,
        `/tmp/sbx-job-${Crypto.randomUUID()}`,
        script,
        timeout,
        onOutput,
      );
    }
    const commandAnswer = yield* runArgv(operation, externalId, {
      argv: [...TAILED, ...IN_SANDBOX_HOME, ...commandArguments(script, timeout)],
      stdin: script,
      timeoutSeconds: callSeconds,
    });
    const commandResult: CommandResult = {
      exitCode: commandAnswer.exitCode,
      outputTail: outputTailOf(commandAnswer.stdout + commandAnswer.stderr),
    };
    return commandResult;
  });

  const snapshotNamed = (operation: string, snapshotName: string) =>
    send(operation, HttpClientRequest.get(`${baseUrl}/v1/snapshots`)).pipe(
      Effect.flatMap(decoded(operation, SnapshotList)),
      Effect.map(({ snapshots }) =>
        Option.fromUndefinedOr(snapshots.find((snapshot) => snapshot.name === snapshotName)),
      ),
    );

  const deleteSnapshot = (operation: string, snapshotId: string) =>
    send(
      operation,
      HttpClientRequest.delete(`${baseUrl}/v1/snapshots/${snapshotId}`).pipe(
        HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, Crypto.randomUUID()),
        HttpClientRequest.setHeader(CONFIRM_DELETE_HEADER, snapshotId),
      ),
    ).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  /**
   * Waits for a snapshot to be saved. Every step worked, so one that can't be saved is Instabox's
   * failure, not the build's; it is removed.
   */
  const savedSnapshot = Effect.fnUntraced(function* (snapshotId: string) {
    const snapshot = yield* send(
      "buildImage",
      HttpClientRequest.get(`${baseUrl}/v1/snapshots/${snapshotId}`),
    ).pipe(
      Effect.flatMap(decoded("buildImage", Snapshot)),
      Effect.repeat({
        schedule: Schedule.spaced(SNAPSHOT_POLL),
        // oxlint-disable-next-line sbx/no-provider-state-polling -- a snapshot buildImage saves, not a VM
        until: (read) => read.status !== "pending",
      }),
    );
    if (snapshot.status === "failed") {
      yield* deleteSnapshot("buildImage", snapshotId);
      return yield* failureOfError(
        "buildImage",
        undefined,
        undefined,
        snapshot.error ?? `Instabox failed the snapshot ${snapshot.name} and gave no reason.`,
      );
    }
    return ImageBuild.cases.Built.make({ reference: snapshot.id });
  });

  /**
   * A machine labelled with the build replays the steps; it is stopped, so the snapshot holds what
   * is on its disk, and saved without `/data` (Instabox's home and swap file: sbx's home is on the
   * system disk), then deleted. A retry finds a snapshot it began saving and waits for it.
   */
  const buildImage = Effect.fnUntraced(
    function* (input: {
      readonly buildId: string;
      readonly name: string;
      readonly from: ImageSource;
      readonly steps: ReadonlyArray<ImageStep>;
      readonly size: SandboxSize;
      readonly log: (text: string) => Effect.Effect<void>;
    }) {
      const snapshotName = snapshotNameOf(input.name, input.buildId);
      const saving = yield* snapshotNamed("buildImage", snapshotName);
      if (Option.isSome(saving)) return yield* savedSnapshot(saving.value.id);
      yield* destroyLabelled("buildImage", `${BUILD_LABEL}:${input.buildId}`, undefined);
      // A new key each time: Instabox answers a reused key with the first create's machine, which
      // the line above may just have deleted. The snapshot keeps the machine's size, so the machine
      // runs at the size of the sandboxes that start from it.
      const { machineId, starting } = yield* createAtSize(
        "buildImage",
        Crypto.randomUUID(),
        {
          ...ImageSource.$match(input.from, {
            PublicImage: () => ({ templateId: BUILD_TEMPLATE, guestUser: SANDBOX_USER }),
            BuiltImage: ({ reference }) => ({ snapshotId: reference }),
          }),
          metadata: { [BUILD_LABEL]: input.buildId },
          deleteAfterSeconds: BUILD_MACHINE_LIFETIME_SECONDS,
        },
        input.size,
      );
      yield* input.log(`Instabox machine ${machineId}\n`);
      if (Option.isSome(starting)) yield* untilDone("buildImage", starting.value);
      if (ImageSource.$is("PublicImage")(input.from)) {
        const homeMade = yield* runArgv("buildImage", machineId, {
          argv: ["sudo", "install", "-d", "-o", SANDBOX_USER, "-g", SANDBOX_USER, SANDBOX_HOME],
          timeoutSeconds: JOB_CALL_SECONDS,
        });
        if (homeMade.exitCode !== 0) {
          return ImageBuild.cases.BuildFailed.make({
            message: `Making ${SANDBOX_HOME} failed: ${homeMade.stderr}`,
          });
        }
      }
      const stepFailure = yield* replayImageSteps(
        input.steps,
        (command, cwd, onOutput) =>
          runCommand(
            "buildImage",
            machineId,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
            onOutput,
          ),
        input.log,
      );
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* input.log("▸ stopping the machine\n");
      yield* untilDone("buildImage", yield* changeMachine("buildImage", machineId, "stop"));
      yield* input.log(`▸ saving snapshot ${snapshotName}\n`);
      const snapshot = yield* send(
        "buildImage",
        HttpClientRequest.post(`${baseUrl}/v1/machines/${machineId}/snapshots`).pipe(
          HttpClientRequest.setHeader(IDEMPOTENCY_KEY_HEADER, Crypto.randomUUID()),
          HttpClientRequest.bodyJsonUnsafe({ name: snapshotName, rootOnly: true }),
        ),
      ).pipe(Effect.flatMap(decoded("buildImage", Snapshot)));
      return yield* savedSnapshot(snapshot.id);
    },
    (build, input) =>
      build.pipe(
        Effect.ensuring(
          destroyLabelled("buildImage", `${BUILD_LABEL}:${input.buildId}`, undefined).pipe(
            Effect.ignore,
          ),
        ),
      ),
    asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
  );

  /** The token sbx keeps in the machine for a port's publication, if it has one. */
  const storedPortToken = Effect.fnUntraced(function* (externalId: string, port: number) {
    const tokenRead = yield* runCommand(
      "portEndpoint",
      externalId,
      commandScript({ command: `sudo cat ${portTokenFileOf(port)} 2>/dev/null || true` }),
      PORT_COMMAND_TIMEOUT,
    );
    if (tokenRead.exitCode !== 0) return Option.none();
    return portTokenRecordOf(tokenRead.outputTail);
  });

  const publishedPortsOf = (externalId: string) =>
    send("portEndpoint", HttpClientRequest.get(`${baseUrl}/v1/machines/${externalId}/ports`)).pipe(
      Effect.flatMap(decoded("portEndpoint", PublishedPortList)),
    );

  /**
   * Publishes the port as private with a new token and keeps the token in the machine. A new token
   * closes the connections that used the old one, so it is made only when sbx has none.
   */
  const publishPrivately = Effect.fnUntraced(function* (
    externalId: string,
    port: number,
    rotateToken: boolean,
  ) {
    const publishRequest: { port: number; access: "private"; rotateToken?: boolean } = {
      port,
      access: "private",
    };
    if (rotateToken) publishRequest.rotateToken = true;
    const published = yield* send(
      "portEndpoint",
      HttpClientRequest.post(`${baseUrl}/v1/machines/${externalId}/ports`).pipe(
        HttpClientRequest.bodyJsonUnsafe(publishRequest),
      ),
    ).pipe(Effect.flatMap(decoded("portEndpoint", PublishedPort)));
    if (published.token === undefined) {
      return yield* new PortNotPublished({
        message: `Instabox published port ${port} without its token.`,
      });
    }
    const endpoint = yield* portEndpointOf(port, published.url, published.token);
    const tokenStored = yield* runCommand(
      "portEndpoint",
      externalId,
      commandScript({
        command: `printf '%s %s' "$SBX_PORT_PUBLICATION" "$SBX_PORT_TOKEN" | sudo sh -c 'umask 077 && mkdir -p ${PORT_TOKENS_DIRECTORY} && cat >${portTokenFileOf(port)}'`,
        env: {
          SBX_PORT_PUBLICATION: published.id,
          SBX_PORT_TOKEN: Redacted.make(published.token),
        },
      }),
      PORT_COMMAND_TIMEOUT,
    );
    if (tokenStored.exitCode !== 0) {
      return yield* new PortNotPublished({
        message: `Keeping port ${port}'s token in the machine failed (exit ${tokenStored.exitCode}).`,
      });
    }
    return endpoint;
  });

  /**
   * Publishes the port under its lock in the machine, after reading again what another resolution
   * may have published while this one waited.
   */
  const publishLocked = Effect.fnUntraced(
    function* (externalId: string, port: number, lease: string) {
      const locked = yield* runCommand(
        "portEndpoint",
        externalId,
        commandScript({ command: portLockCommandOf(port), env: { SBX_PORT_LEASE: lease } }),
        PORT_LOCK_COMMAND_TIMEOUT,
      );
      if (locked.exitCode !== 0) {
        return yield* new PortNotPublished({ message: lastLineOf(locked.outputTail) });
      }
      const { publication, current } = currentPublicationOf(
        yield* publishedPortsOf(externalId),
        port,
        portTokenRecordOf(locked.outputTail),
      );
      if (Option.isSome(current)) {
        return yield* portEndpointOf(port, current.value.url, current.value.token);
      }
      return yield* publishPrivately(externalId, port, publication?.access === "private");
    },
    (publish, externalId, port, lease) =>
      publish.pipe(
        Effect.ensuring(
          cleanupCommand(
            runCommand(
              "portEndpoint",
              externalId,
              commandScript({ command: portUnlockCommandOf(port), env: { SBX_PORT_LEASE: lease } }),
              PORT_COMMAND_TIMEOUT,
            ),
          ),
        ),
      ),
  );

  const portEndpoint = Effect.fnUntraced(
    function* ({ externalId, port }: { readonly externalId: string; readonly port: number }) {
      const [publishedPorts, storedToken] = yield* Effect.all(
        [publishedPortsOf(externalId), storedPortToken(externalId, port)],
        { concurrency: 2 },
      );
      const { current } = currentPublicationOf(publishedPorts, port, storedToken);
      if (Option.isSome(current)) {
        return yield* portEndpointOf(port, current.value.url, current.value.token);
      }
      return yield* publishLocked(externalId, port, Crypto.randomUUID());
    },
    asProviderCall("portEndpoint", PORT_ENDPOINT_TIMEOUT),
  );

  const pause = Effect.fnUntraced(function* (externalId: string) {
    const machine = yield* machineOf("pause", externalId);
    if (Option.isSome(machine) && isPauseUnderway(machine.value.state)) return;
    yield* changeMachine("pause", externalId, "suspend");
  }, asProviderCall("pause"));

  // A stopped machine (stopped from inside, or by Instabox) starts; a paused one resumes.
  const resume = Effect.fnUntraced(function* ({
    externalId,
  }: {
    readonly externalId: string;
    readonly operationId: OperationId;
  }) {
    const machine = yield* machineOf("resume", externalId);
    if (Option.isSome(machine) && isRunningOrComing(machine.value.state)) return externalId;
    if (Option.isSome(machine) && machine.value.state === "stopped") {
      yield* changeMachine("resume", externalId, "start");
      return externalId;
    }
    yield* changeMachine("resume", externalId, "resume");
    return externalId;
  }, asProviderCall("resume"));

  const create = (input: {
    readonly sandboxId: SandboxId;
    readonly operationId: OperationId;
    readonly image: string;
    readonly size: SandboxSize;
  }) =>
    createAtSize(
      "create",
      input.operationId,
      { snapshotId: input.image, metadata: { [SANDBOX_LABEL]: input.sandboxId } },
      input.size,
    ).pipe(
      Effect.map(({ machineId }) => machineId),
      asProviderCall("create", CREATE_TIMEOUT),
    );

  return {
    providerId: Providers.Instabox,
    create,

    state: (externalId) =>
      machineOf("state", externalId).pipe(
        Effect.map(Option.flatMap(stateOf)),
        asProviderCall("state"),
      ),

    startingDetail: (externalId) =>
      machineOf("startingDetail", externalId).pipe(
        Effect.map((machine) =>
          Option.flatMap(machine, (known) => startingPhaseOf(stateOf(known), known.state)),
        ),
        asProviderCall("startingDetail"),
      ),

    pause,
    resume,

    destroy: (externalId) => deleteMachine("destroy", externalId).pipe(asProviderCall("destroy")),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand("exec", externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    buildImage,

    discardBuild: ({ buildId, name }) =>
      destroyLabelled("discardBuild", `${BUILD_LABEL}:${buildId}`, undefined).pipe(
        Effect.andThen(snapshotNamed("discardBuild", snapshotNameOf(name, buildId))),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (snapshot) => deleteSnapshot("discardBuild", snapshot.id),
          }),
        ),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) =>
      deleteSnapshot("deleteImage", reference).pipe(asProviderCall("deleteImage")),

    portEndpoint,

    isPortClosed: isInstaboxPortClosed,

    reservedPorts: INSTABOX_PORTS,

    webhooks: Option.none(),

    checkKey: send(
      "checkKey",
      HttpClientRequest.get(`${baseUrl}/v1/machines`).pipe(
        HttpClientRequest.setUrlParam("limit", "1"),
      ),
    ).pipe(Effect.asVoid, asProviderCall("checkKey")),

    labelledSandboxes: listMachines("list", undefined).pipe(
      Effect.map((machines) =>
        machines.flatMap((machine) => {
          const sandboxId = machine.metadata?.[SANDBOX_LABEL];
          if (sandboxId === undefined || isGone(machine.state)) return [];
          return [{ sandboxId, externalId: machine.id }];
        }),
      ),
      asProviderCall("list"),
    ),

    destroyLeaks: ({ sandboxId, keep }) =>
      destroyLabelled("destroyLeaks", `${SANDBOX_LABEL}:${sandboxId}`, keep).pipe(
        asProviderCall("destroyLeaks"),
      ),
  };
};
