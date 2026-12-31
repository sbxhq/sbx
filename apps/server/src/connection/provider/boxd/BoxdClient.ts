import * as Boxd from "@distilled.cloud/boxd";
import * as Protobuf from "@distilled.cloud/core/protobuf";
import { GRPC_STATUS_NAMES } from "@distilled.cloud/core/protocol-grpc";
import {
  type OperationId,
  Providers,
  SANDBOX_USER,
  type SandboxId,
  type SandboxSize,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallFailure, type CallGuards } from "../../../external/calls.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import { replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  isPortClosedBy,
  SANDBOX_LABEL,
  startingPhaseOf,
} from "../ProviderClient.ts";
import {
  INCOMPLETE_SCRIPT_EXIT_CODE,
  cleanupCommand,
  commandFile,
  commandScript,
  shellQuote,
} from "../shell.ts";

/** boxd sends no events about machines' states; sbx reads them. */
export const BOXD_WEBHOOK_SETUP = WebhookSetups.Unsupported;

/** boxd's sizes, `<vCPU>x<memory GiB>`: 1x4, 2x8 (its default), 4x16 and 8x32. */
const GIBIBYTE = 1024 ** 3;
const BOXD_SIZES: {
  readonly [Size in SandboxSize]: { readonly vcpu: number; readonly memoryBytes: string };
} = {
  small: { vcpu: 1, memoryBytes: String(4 * GIBIBYTE) },
  medium: { vcpu: 2, memoryBytes: String(8 * GIBIBYTE) },
  large: { vcpu: 4, memoryBytes: String(16 * GIBIBYTE) },
};

/**
 * A machine's `status` as boxd's API answers it, in our words. `suspended` (standby, memory in
 * RAM), `hibernated` (memory on disk) and `stopped` (memory gone) are all paused: sbx turns boxd's
 * own idle timers off, so only a pause puts a machine there. `migrating` moves it between hosts.
 */
const BOXD_STATES = {
  pending: Option.some(ProviderSandboxStates.Starting),
  starting: Option.some(ProviderSandboxStates.Starting),
  migrating: Option.some(ProviderSandboxStates.Starting),
  running: Option.some(ProviderSandboxStates.Running),
  suspended: Option.some(ProviderSandboxStates.Paused),
  hibernated: Option.some(ProviderSandboxStates.Paused),
  stopped: Option.some(ProviderSandboxStates.Paused),
  failed: Option.some(ProviderSandboxStates.Failed),
  destroyed: Option.none<ProviderSandboxState>(),
};

const BoxdStatus = Schema.Literals(Record.keys(BOXD_STATES));
const decodeBoxdStatus = Schema.decodeUnknownOption(BoxdStatus);

/** A status this client doesn't know yet counts as starting: the operation's wait gives up on it. */
const stateOf = (machine: Boxd.GetVmResponse) =>
  Option.match(decodeBoxdStatus(machine.status), {
    onNone: () => Option.some<ProviderSandboxState>(ProviderSandboxStates.Starting),
    onSome: (boxdStatus) => BOXD_STATES[boxdStatus],
  });

/** The statuses in which boxd refuses to hibernate a machine that will soon run. */
const isUnsettledStatus = Schema.is(Schema.Literals(["pending", "starting", "migrating"]));

/**
 * FAILED_PRECONDITION, from the body distilled's SDK gives a gRPC status: it reads 9 as a 400, as
 * it does INVALID_ARGUMENT and OUT_OF_RANGE, so only the code tells them apart.
 */
const isFailedPrecondition = Schema.is(Schema.Struct({ code: Schema.Literal(9) }));

/**
 * How much of each id a machine's name keeps: its random end. A name is unique across boxd and
 * becomes a DNS label (`<name>.boxd.sh`, `<proxy>.<name>.boxd.sh`), so it stays short.
 */
const NAME_PART_CHARACTERS = 8;

const nameEndOf = (typeId: string) => typeId.slice(-NAME_PART_CHARACTERS);

/**
 * The name of the machine an operation starts: the sandbox's and the operation's. boxd refuses a
 * name in use, so a retried create finds the machine the first started, while a later operation
 * never takes over an earlier one's, which may be parked as a dead letter for a person to destroy.
 */
const startedMachineName = (sandboxId: SandboxId, operationId: OperationId) =>
  `sbx-${nameEndOf(sandboxId)}-${nameEndOf(operationId)}`;

/** A snapshot's name is unique per organization; a build's own makes it the build's alone. */
const BUILD_ID_CHARACTERS = 12;
const snapshotNameOf = (name: string, buildId: string) =>
  `${name}-${buildId.slice(-BUILD_ID_CHARACTERS)}`;

/** The default proxy, `<machine>.boxd.sh`, which forwards to whatever listens on a common port. */
const DEFAULT_PROXY_NAME = "";

/** Each port sbx reaches is a proxy of its own, `p<port>.<machine>.boxd.sh`. */
const portProxyName = (port: number) => `p${port}`;

/** "on": a request needs a boxd credential with access to the machine, which boxd removes. */
const PROXY_AUTH_ON = "on";

/**
 * A port nothing listens on: assumed to be the proxy's 502, which boxd's documentation doesn't
 * describe.
 */
const isBoxdPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: [] }]);

/** How often, and how long, `portEndpoint` waits for a new proxy's certificate. */
const PROXY_CERTIFICATE_POLL = Duration.seconds(2);
const PROXY_CERTIFICATE_WAIT = Duration.seconds(45);

/** How often a build looks whether its machine has started, or its snapshot has been saved. */
const BUILD_POLL = Duration.seconds(2);

/**
 * boxd's gRPC-Web calls that distilled's SDK lacks: `Exec` (a bidirectional stream, which
 * gRPC-Web runs half-duplex: every request message is sent, then the answer is read) and proxy
 * sign-in, whose fields its generated `CreateProxy` doesn't have. Each message is the proto's,
 * reduced to the fields sbx sends and reads.
 */
const BOXD_SERVICE = "boxd.api.v1.BoxdApi";
const EXEC_CHUNK = "boxd.api.v1.ExecChunk";
const CREATE_PROXY_REQUEST = "boxd.api.v1.CreateProxyRequest";
const CREATE_PROXY_RESPONSE = "boxd.api.v1.CreateProxyResponse";
const SET_PROXY_AUTH_REQUEST = "boxd.api.v1.SetProxyAuthRequest";
const SET_PROXY_AUTH_RESPONSE = "boxd.api.v1.SetProxyAuthResponse";

const HAND_WRITTEN_DESCRIPTORS: Protobuf.ProtoDescriptors = {
  messages: {
    [EXEC_CHUNK]: [
      [1, "data", "bytes"],
      [4, "command", "string"],
      [5, "vmId", "string"],
      [6, "exitCode", "int32"],
      [10, "isStderr", "bool"],
    ],
    [CREATE_PROXY_REQUEST]: [
      [1, "name", "string"],
      [3, "port", "uint32"],
      [4, "vm", "string"],
      [5, "auth", "string"],
    ],
    [CREATE_PROXY_RESPONSE]: [
      [1, "name", "string"],
      [3, "domain", "string"],
      [5, "auth", "bool"],
    ],
    [SET_PROXY_AUTH_REQUEST]: [
      [1, "vm", "string"],
      [2, "name", "string"],
      [3, "auth", "string"],
    ],
    [SET_PROXY_AUTH_RESPONSE]: [[1, "auth", "bool"]],
  },
  enums: {},
  methods: {},
};

/** An exec answer's message: output (base64, as proto3 JSON has bytes), and the exit code last. */
const ExecChunk = Schema.Struct({
  data: Schema.optionalKey(Schema.String),
  exitCode: Schema.optionalKey(Schema.Int),
});
const decodeExecChunk = Schema.decodeUnknownSync(ExecChunk);

const ProxyAuthAnswer = Schema.Struct({ auth: Schema.optionalKey(Schema.Boolean) });

const CreatedProxy = Schema.Struct({
  domain: Schema.optionalKey(Schema.String),
  auth: Schema.optionalKey(Schema.Boolean),
});

const GRPC_WEB_CONTENT_TYPE = "application/grpc-web+proto";

/** An exec's output is kept from its end, in bytes: a UTF-8 character takes up to four. */
const OUTPUT_TAIL_BYTES = OUTPUT_TAIL_CHARACTERS * 4;

const providerFailure = (
  operation: string,
  callFailure: CallFailure,
  retryable: boolean,
  message: string,
) =>
  new ProviderError({
    providerId: Providers.Boxd,
    operation,
    failure: callFailure,
    retryable,
    message,
  });

/** What a gRPC status means, in the words of distilled's errors for the other calls. */
const failureOfGrpcStatus = (operation: string, grpcStatus: number, grpcMessage: string) => {
  const message = grpcMessage || `boxd answered ${GRPC_STATUS_NAMES[grpcStatus] ?? grpcStatus}.`;
  switch (grpcStatus) {
    case 7:
    case 16:
      return providerFailure(operation, "unauthorized", false, message);
    case 5:
      return providerFailure(operation, "not-found", false, message);
    case 8:
      return providerFailure(operation, "quota", false, message);
    case 4:
      return providerFailure(operation, "timeout", true, message);
    case 2:
    case 13:
    case 14:
      return providerFailure(operation, "unavailable", true, message);
    case 10:
      return providerFailure(operation, "rejected", true, message);
    case 3:
    case 6:
    case 9:
    case 11:
      return providerFailure(operation, "rejected", false, message);
    case 12:
      return providerFailure(operation, "unsupported", false, message);
    default:
      return providerFailure(operation, "unknown", false, message);
  }
};

/** A non-OK gRPC status of a hand-written call, until its caller turns it into a `ProviderError`. */
class GrpcStatusFailure extends Schema.TaggedError<GrpcStatusFailure>()("GrpcStatusFailure", {
  operation: Schema.String,
  grpcStatus: Schema.Int,
  message: Schema.String,
}) {}

const GRPC_ALREADY_EXISTS = 6;

const asProviderFailure = ({ operation, grpcStatus, message }: GrpcStatusFailure) =>
  Effect.fail(failureOfGrpcStatus(operation, grpcStatus, message));

/** An HTTP answer that isn't gRPC-Web's 200, from whatever sits in front of boxd's API. */
const failureOfHttpStatus = (operation: string, status: number, body: string) => {
  const message = body.slice(0, OUTPUT_TAIL_CHARACTERS) || `boxd answered ${status}.`;
  // A 403 from in front of the API refuses this request, not the key, which boxd checks itself.
  if (status === 401) {
    return providerFailure(operation, "unauthorized", false, message);
  }
  if (status === 404) return providerFailure(operation, "not-found", false, message);
  if (status === 429) return providerFailure(operation, "quota", true, message);
  if (status >= 500) return providerFailure(operation, "unavailable", true, message);
  return providerFailure(operation, "rejected", false, message);
};

const encode = (operation: string, messageName: string, message: object) =>
  Effect.try({
    try: () => Protobuf.encodeMessageOrThrow(HAND_WRITTEN_DESCRIPTORS, messageName, message),
    catch: (cause) => providerFailure(operation, "unknown", false, String(cause)),
  });

/** `grpc-message` is percent-encoded. */
const decodeGrpcMessage = (grpcMessage: string) =>
  Effect.try({ try: () => decodeURIComponent(grpcMessage), catch: () => grpcMessage }).pipe(
    Effect.orElseSucceed(() => grpcMessage),
  );

/**
 * A command line, run by boxd with `/bin/sh -c` as its own `boxd` user, that runs `command` as the
 * sandbox user once the base image has made it, after handing it the uploaded script at `path`.
 */
const asSandboxUser = (path: string, command: string) =>
  [
    `if id -u ${SANDBOX_USER} >/dev/null 2>&1; then`,
    `  sudo -n chown ${SANDBOX_USER} ${shellQuote(path)} || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
    `  exec sudo -n -u ${SANDBOX_USER} -H -- ${command}`,
    "fi",
    `exec ${command}`,
  ].join("\n");

const deleteMachine = (machineId: string) =>
  Boxd.destroyVm({ vmId: machineId }).pipe(
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );

/** Every machine with the label (`key` or `key=value`), across the key's organization. */
const labelledMachines = (labelSelector: string) =>
  Boxd.listVms({ allContexts: true, labelSelector: [labelSelector] }).pipe(
    Effect.map(({ vms }) => vms),
  );

const destroyLabelled = (labelSelector: string) =>
  labelledMachines(labelSelector).pipe(
    Effect.flatMap((machines) =>
      Effect.forEach(machines, (machine) => deleteMachine(machine.vmId), { discard: true }),
    ),
  );

const deleteSnapshot = (snapshotName: string) =>
  Boxd.deleteSnapshot({ name: snapshotName }).pipe(
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );

/** A snapshot once it is no longer being saved, or none. */
const savedSnapshot = (snapshotName: string) =>
  Boxd.getSnapshot({ name: snapshotName }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(BUILD_POLL),
      // oxlint-disable-next-line sbx/no-provider-state-polling -- a snapshot buildImage saves, not a VM
      until: ({ snapshot }) => snapshot?.status !== "pending",
    }),
    Effect.map(({ snapshot }) => Option.fromUndefinedOr(snapshot)),
    Effect.catchTag("NotFound", () => Effect.succeedNone),
  );

/**
 * boxd: persistent microVMs ("machines") that hibernate, fork and snapshot. Every call goes through
 * distilled's SDK, except `Exec` and proxy sign-in, which it doesn't have and which this client
 * sends as gRPC-Web itself.
 *
 * boxd has no image builds. A build replays the steps in a machine labelled with the build and
 * saves it as a snapshot (memory and disk) named after the image; a create restores the snapshot
 * into a new machine, which keeps the snapshot's size. A pause hibernates the machine (its memory
 * written to disk, billed for disk only) and a resume wakes it with its processes as they were.
 *
 * Every machine is isolated (no boxd credentials or integrations inside, so a recipe can't act as
 * the connection's key), has boxd's SSH off, its own idle timers off (sbx pauses it), and every
 * proxy, the default one included, requires a boxd sign-in: sbx reaches a port with the key as a
 * bearer token, which boxd removes before the app sees the request.
 */
export const BoxdClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const apiBaseUrl = configuration.apiUrl ?? Boxd.DEFAULT_API_BASE_URL;
  const asProviderCall = providerCalls(
    Providers.Boxd,
    Context.make(
      Boxd.Credentials,
      Effect.succeed({ token: configuration.apiKey, apiBaseUrl }),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  /**
   * One gRPC-Web call: every request message, then each answer message handed to `onMessage` as it
   * arrives. The status comes in the trailer frame, or in the headers of an answer without messages.
   */
  const grpcWebCall = Effect.fnUntraced(function* (
    operation: string,
    method: string,
    requestMessages: ReadonlyArray<Uint8Array>,
    onMessage: (payload: Uint8Array) => void,
  ) {
    const transportFailure = ({ message }: { readonly message: string }) =>
      providerFailure(operation, "unavailable", true, message);
    const response = yield* configuration.httpClient
      .execute(
        HttpClientRequest.post(`${apiBaseUrl}/${BOXD_SERVICE}/${method}`).pipe(
          HttpClientRequest.bearerToken(configuration.apiKey),
          HttpClientRequest.setHeader("x-grpc-web", "1"),
          HttpClientRequest.bodyUint8Array(
            Buffer.concat(requestMessages.map(Protobuf.frame)),
            GRPC_WEB_CONTENT_TYPE,
          ),
        ),
      )
      .pipe(Effect.mapError(transportFailure));
    if (response.status !== 200) {
      const body = yield* response.text.pipe(Effect.mapError(transportFailure));
      return yield* failureOfHttpStatus(operation, response.status, body);
    }
    const frameReader = new Protobuf.FrameReader();
    yield* response.stream.pipe(
      Stream.mapError(transportFailure),
      Stream.runForEach((chunk) =>
        Effect.try({
          try: () => {
            for (const payload of frameReader.pushOrThrow(chunk)) onMessage(payload);
          },
          catch: (cause) => providerFailure(operation, "unknown", false, String(cause)),
        }),
      ),
    );
    const headerStatus = Option.getOrUndefined(Headers.get(response.headers, "grpc-status"));
    const grpcStatus = frameReader.trailers["grpc-status"] ?? headerStatus;
    if (grpcStatus === undefined) {
      return yield* providerFailure(
        operation,
        "unavailable",
        true,
        `boxd ended ${method} without a gRPC status.`,
      );
    }
    if (grpcStatus === "0") return;
    const grpcMessage = yield* decodeGrpcMessage(
      frameReader.trailers["grpc-message"] ??
        Option.getOrElse(Headers.get(response.headers, "grpc-message"), () => ""),
    );
    return yield* new GrpcStatusFailure({
      operation,
      grpcStatus: Number(grpcStatus),
      message: grpcMessage,
    });
  });

  /** A call with one request message and one answer, decoded with the answer's schema. */
  const unaryCall = Effect.fnUntraced(function* <AnswerSchema extends Schema.Constraint>(
    operation: string,
    method: string,
    request: { readonly messageName: string; readonly message: object },
    answer: { readonly messageName: string; readonly schema: AnswerSchema },
  ) {
    const requestMessage = yield* encode(operation, request.messageName, request.message);
    const payloads: Array<Uint8Array> = [];
    yield* grpcWebCall(operation, method, [requestMessage], (payload) => {
      payloads.push(payload);
    });
    const [payload] = payloads;
    if (payload === undefined) {
      return yield* providerFailure(operation, "unknown", false, `boxd answered ${method} empty.`);
    }
    const json = yield* Effect.try({
      try: () =>
        Protobuf.decodeMessageOrThrow(HAND_WRITTEN_DESCRIPTORS, answer.messageName, payload),
      catch: (cause) => providerFailure(operation, "unknown", false, String(cause)),
    });
    return yield* Schema.decodeUnknownEffect(answer.schema)(json).pipe(
      Effect.mapError(({ message }) => providerFailure(operation, "unknown", false, message)),
    );
  });

  /** Requires a boxd sign-in on a machine's proxy, and fails unless boxd says it now does. */
  const requireProxySignIn = Effect.fnUntraced(function* (
    operation: string,
    machineId: string,
    proxyName: string,
  ) {
    const proxyAuth = yield* unaryCall(
      operation,
      "SetProxyAuth",
      {
        messageName: SET_PROXY_AUTH_REQUEST,
        message: { vm: machineId, name: proxyName, auth: PROXY_AUTH_ON },
      },
      { messageName: SET_PROXY_AUTH_RESPONSE, schema: ProxyAuthAnswer },
    ).pipe(Effect.catchTag("GrpcStatusFailure", asProviderFailure));
    if (proxyAuth.auth !== true) {
      return yield* providerFailure(
        operation,
        "unsupported",
        false,
        `boxd didn't turn on sign-in for proxy "${proxyName}" of ${machineId}.`,
      );
    }
  });

  /**
   * What every machine sbx starts gets, again after a restore (which keeps most of it from the
   * snapshot): its default proxy behind a sign-in, no bot check in front of sbx's requests, and no
   * idle timers, which would sleep a machine mid-build (they watch network traffic, not CPU).
   */
  const lockDown = Effect.fnUntraced(function* (operation: string, machineId: string) {
    yield* requireProxySignIn(operation, machineId, DEFAULT_PROXY_NAME);
    yield* Boxd.setBotProtection({ vmId: machineId, mode: "off" });
    yield* Boxd.setAutoSuspendTimeout({ vmId: machineId, timeoutSecs: 0 });
    yield* Boxd.setAutoHibernateTimeout({ vmId: machineId, timeoutSecs: 0 });
  });

  /** What every new machine is created with; a restore takes it too, and keeps its own size. */
  const machineConfig = { network: { ssh: false }, srf: { autoSuspendTimeoutSecs: 0 } };

  /**
   * Runs a script with `bash -lc` and waits for it. The script is uploaded to a file the command
   * deletes as it opens it (`commandFile`), so no secret is in the command; the command runs as
   * the sandbox user. Cancelling the call (its deadline) makes boxd kill the command's process
   * group, and the VM's own deadline ends it if sbx goes away.
   */
  const runScript = Effect.fnUntraced(function* (
    machineId: string,
    script: string,
    timeout: Duration.Duration,
    onOutput?: (outputTail: string) => void,
  ) {
    const { path, command } = commandFile(script, timeout);
    const removeScript = cleanupCommand(Boxd.deletePath({ vmId: machineId, path }));
    yield* Boxd.uploadFile({
      vmId: machineId,
      path,
      data: Buffer.from(script).toString("base64"),
    }).pipe(Effect.onError(() => removeScript));
    const execRequest = yield* encode("exec", EXEC_CHUNK, {
      vmId: machineId,
      command: asSandboxUser(path, command),
    });
    let outputTail = Buffer.alloc(0);
    let exitCode = 0;
    let answerFrames = 0;
    yield* grpcWebCall("exec", "Exec", [execRequest], (payload) => {
      answerFrames += 1;
      const execChunk = decodeExecChunk(
        Protobuf.decodeMessageOrThrow(HAND_WRITTEN_DESCRIPTORS, EXEC_CHUNK, payload),
      );
      if (execChunk.data !== undefined) {
        outputTail = Buffer.concat([outputTail, Buffer.from(execChunk.data, "base64")]).subarray(
          -OUTPUT_TAIL_BYTES,
        );
        onOutput?.(outputTailOf(outputTail.toString("utf8")));
      }
      // proto3 leaves a zero out, so an exit code of 0 never arrives as one.
      if (execChunk.exitCode !== undefined) exitCode = execChunk.exitCode;
    }).pipe(
      Effect.catchTag("GrpcStatusFailure", asProviderFailure),
      Effect.onError(() => removeScript),
    );
    // Without a single answer, the missing exit code isn't a zero left out: nothing says it worked.
    if (answerFrames === 0) {
      yield* removeScript;
      return yield* providerFailure(
        "exec",
        "unknown",
        false,
        "boxd ended the command without an answer.",
      );
    }
    return { exitCode, outputTail: outputTailOf(outputTail.toString("utf8")) };
  });

  /** Waits until a new machine is running; any other settled state ends the wait as a failure. */
  const untilRunning = Effect.fnUntraced(function* (operation: string, machineId: string) {
    const machine = yield* Boxd.getVm({ vmId: machineId }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(BUILD_POLL),
        // oxlint-disable-next-line sbx/no-provider-state-polling -- the build's own machine, which buildImage runs its steps in
        until: (polled) => !Option.contains(stateOf(polled), ProviderSandboxStates.Starting),
      }),
    );
    if (!Option.contains(stateOf(machine), ProviderSandboxStates.Running)) {
      return yield* providerFailure(
        operation,
        "unknown",
        false,
        `The machine ended ${machine.status}, not running.`,
      );
    }
  });

  /**
   * Restores a snapshot into a machine named `name` with exactly `labels` (a restore inherits the
   * snapshot's, which are its build's). A restore sent again after a lost answer is refused for the
   * name, and finds the machine the first made, when it carries the same labels.
   */
  const restore = Effect.fnUntraced(function* (input: {
    readonly operation: string;
    readonly snapshot: string;
    readonly name?: string;
    readonly labels: { readonly [key: string]: string };
  }) {
    const machineId = yield* Boxd.createVmFromSnapshot({
      snapshot: input.snapshot,
      name: input.name,
      labels: { ...input.labels },
      isolated: true,
      config: machineConfig,
    }).pipe(
      Effect.map(({ vmId }) => vmId),
      Effect.catchTag("Conflict", (conflict) => {
        if (input.name === undefined) return Effect.fail(conflict);
        return Boxd.getVm({ vmId: input.name }).pipe(
          Effect.flatMap((machine) => {
            const isOurs = Object.entries(input.labels).every(
              ([key, value]) => machine.labels[key] === value,
            );
            if (!isOurs) return Effect.fail(conflict);
            return Effect.succeed(machine.vmId);
          }),
          Effect.catchTag("NotFound", () => Effect.fail(conflict)),
        );
      }),
    );
    yield* Boxd.updateVmLabels({ vm: machineId, set: { ...input.labels }, replaceAll: true });
    yield* lockDown(input.operation, machineId);
    return machineId;
  });

  /**
   * boxd takes an organization key for every call sbx makes, and then its proxies refuse it, so
   * nobody would get in to a sandbox. An API key can't read its own kind; boxd documents that
   * organization operations refuse an organization key and take a member's.
   */
  const checkKey = Effect.gen(function* () {
    // boxd's list has no limit; `whoami` is its cheapest call that checks the key.
    yield* Boxd.whoami({});
    yield* Boxd.getOrgMembers({}).pipe(
      Effect.catchTag("Forbidden", () =>
        Effect.fail(providerFailure("checkKey", "unauthorized", false, "it's not a member key.")),
      ),
    );
  }).pipe(asProviderCall("checkKey"));

  const create = Effect.fnUntraced(
    function* ({
      sandboxId,
      operationId,
      image,
    }: {
      readonly sandboxId: SandboxId;
      readonly operationId: OperationId;
      readonly image: string;
    }) {
      return yield* restore({
        operation: "create",
        snapshot: image,
        name: startedMachineName(sandboxId, operationId),
        labels: { [SANDBOX_LABEL]: sandboxId },
      });
    },
    asProviderCall("create", CREATE_TIMEOUT),
  );

  // A machine that is already asleep or stopped stays as it is. One still starting or moving
  // refuses to hibernate until it runs, so that refusal is worth trying again.
  const pause = Effect.fnUntraced(function* (externalId: string) {
    const machine = yield* Boxd.getVm({ vmId: externalId });
    if (Option.contains(stateOf(machine), ProviderSandboxStates.Paused)) return;
    yield* Boxd.hibernateVm({ vmId: externalId }).pipe(
      Effect.catchTag(
        "BadRequest",
        Effect.fnUntraced(function* (badRequest) {
          const isUnsettled =
            isUnsettledStatus(machine.status) && isFailedPrecondition(badRequest.body);
          if (!isUnsettled) return yield* badRequest;
          return yield* providerFailure("pause", "rejected", true, badRequest.message);
        }),
      ),
    );
  }, asProviderCall("pause"));

  // `wake` takes a machine on standby or hibernated; a stopped one boots again.
  const resume = Effect.fnUntraced(function* ({ externalId }: { readonly externalId: string }) {
    const machine = yield* Boxd.getVm({ vmId: externalId });
    if (machine.status === "stopped") {
      yield* Boxd.startVm({ vmId: externalId });
      return externalId;
    }
    if (Option.contains(stateOf(machine), ProviderSandboxStates.Paused)) {
      yield* Boxd.wakeVm({ vmId: externalId });
    }
    return externalId;
  }, asProviderCall("resume"));

  /**
   * A port's own proxy, behind a sign-in, created with it so it is never open; one that exists is
   * pointed at the port and signed in again, in case someone changed it.
   */
  const portEndpoint = Effect.fnUntraced(function* ({
    externalId,
    port,
  }: {
    readonly externalId: string;
    readonly port: number;
  }) {
    const proxyName = portProxyName(port);
    const listedProxy = Boxd.listProxies({ vm: externalId }).pipe(
      Effect.map(({ proxies }) =>
        Option.fromUndefinedOr(proxies.find((proxy) => proxy.name === proxyName)),
      ),
    );
    const useExisting = Effect.fnUntraced(function* (existing: Boxd.ProxyInfo) {
      if (existing.effectivePort !== port) {
        yield* Boxd.setProxyPort({ vm: externalId, name: proxyName, port: String(port) });
      }
      yield* requireProxySignIn("portEndpoint", externalId, proxyName);
      return existing.domain;
    });
    const createProxy = Effect.fnUntraced(function* () {
      const createdProxy = yield* unaryCall(
        "portEndpoint",
        "CreateProxy",
        {
          messageName: CREATE_PROXY_REQUEST,
          message: { vm: externalId, name: proxyName, port, auth: PROXY_AUTH_ON },
        },
        { messageName: CREATE_PROXY_RESPONSE, schema: CreatedProxy },
      );
      if (createdProxy.auth !== true) {
        yield* Boxd.deleteProxy({ vm: externalId, name: proxyName }).pipe(Effect.ignore);
        return yield* providerFailure(
          "portEndpoint",
          "unsupported",
          false,
          `boxd made proxy "${proxyName}" of ${externalId} without a sign-in.`,
        );
      }
      return createdProxy.domain ?? "";
    });
    // Another call for the same port may make the proxy between the list and the create.
    const createOrUseExisting = createProxy().pipe(
      Effect.catchTag("GrpcStatusFailure", (grpcStatusFailure) => {
        if (grpcStatusFailure.grpcStatus !== GRPC_ALREADY_EXISTS)
          return asProviderFailure(grpcStatusFailure);
        return listedProxy.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => asProviderFailure(grpcStatusFailure),
              onSome: useExisting,
            }),
          ),
        );
      }),
    );
    const domain = yield* listedProxy.pipe(
      Effect.flatMap(Option.match({ onNone: () => createOrUseExisting, onSome: useExisting })),
    );
    if (domain === "") {
      return yield* providerFailure(
        "portEndpoint",
        "unknown",
        true,
        `boxd lists no domain for proxy "${proxyName}" of ${externalId}.`,
      );
    }
    const origin = `https://${domain}`;
    // A new proxy's host fails the TLS handshake until boxd has its certificate, measured at 10
    // to 25 seconds. Without credentials the proxy answers before the machine is reached.
    yield* configuration.httpClient.execute(HttpClientRequest.head(origin)).pipe(
      Effect.retry(Schedule.spaced(PROXY_CERTIFICATE_POLL)),
      Effect.timeoutOrElse({
        duration: PROXY_CERTIFICATE_WAIT,
        orElse: () =>
          Effect.fail(
            providerFailure(
              "portEndpoint",
              "unavailable",
              true,
              `${origin} didn't accept a TLS connection within ${Duration.format(PROXY_CERTIFICATE_WAIT)}.`,
            ),
          ),
      }),
    );
    return {
      origin: Redacted.make(origin),
      headers: {
        // Lowercase: the preview proxy matches a header by its lowercase name.
        authorization: Redacted.make(`Bearer ${Redacted.value(configuration.apiKey)}`),
      },
      cookies: {},
    };
  }, asProviderCall("portEndpoint"));

  const buildImage = Effect.fnUntraced(
    function* ({
      buildId,
      name,
      from,
      steps,
      size,
      log,
    }: Parameters<ProviderClient["buildImage"]>[0]) {
      const snapshotName = snapshotNameOf(name, buildId);
      const buildLabels = { [BUILD_LABEL]: buildId };
      const earlier = yield* savedSnapshot(snapshotName);
      if (Option.isSome(earlier) && earlier.value.status === "ready") {
        return ImageBuild.cases.Built.make({ reference: snapshotName });
      }
      // A build that was cut off (a crash, a deadline) may have left its machine behind.
      yield* destroyLabelled(`${BUILD_LABEL}=${buildId}`);
      let machineId: string;
      if (ImageSource.$is("BuiltImage")(from)) {
        machineId = yield* restore({
          operation: "buildImage",
          snapshot: from.reference,
          labels: buildLabels,
        });
      } else {
        yield* log(`boxd machines start from boxd's own Ubuntu 24.04, not ${from.image}.\n`);
        const createdMachine = yield* Boxd.createVm({
          labels: buildLabels,
          isolated: true,
          config: { ...machineConfig, ...BOXD_SIZES[size] },
        });
        machineId = createdMachine.vmId;
        yield* lockDown("buildImage", machineId);
      }
      yield* log(`boxd machine ${machineId}\n`);
      yield* untilRunning("buildImage", machineId);
      const stepFailure = yield* replayImageSteps(
        steps,
        (command, cwd, onOutput) =>
          runScript(
            machineId,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
            onOutput,
          ),
        log,
      );
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* log(`▸ saving snapshot ${snapshotName}\n`);
      yield* Boxd.createSnapshot({ vm: machineId, name: snapshotName });
      const saved = yield* savedSnapshot(snapshotName);
      // Every step worked, so a snapshot that can't be saved is boxd's failure, not the build's.
      if (Option.isNone(saved) || saved.value.status !== "ready") {
        const reason = Option.match(saved, {
          onNone: () => "boxd lists no such snapshot",
          onSome: (snapshot) => snapshot.failureReason || snapshot.status,
        });
        return yield* providerFailure(
          "buildImage",
          "unknown",
          true,
          `Saving snapshot ${snapshotName} failed: ${reason}.`,
        );
      }
      return ImageBuild.cases.Built.make({ reference: snapshotName });
    },
    (build, { buildId }) =>
      build.pipe(Effect.ensuring(destroyLabelled(`${BUILD_LABEL}=${buildId}`).pipe(Effect.ignore))),
    asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
  );

  return {
    providerId: Providers.Boxd,
    create,

    state: (externalId) =>
      Boxd.getVm({ vmId: externalId }).pipe(
        Effect.map(stateOf),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asProviderCall("state"),
      ),

    startingDetail: (externalId) =>
      Boxd.getVm({ vmId: externalId }).pipe(
        Effect.map((machine) => startingPhaseOf(stateOf(machine), machine.status)),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asProviderCall("startingDetail"),
      ),

    pause,
    resume,

    destroy: (externalId) => deleteMachine(externalId).pipe(asProviderCall("destroy")),

    buildImage,

    // The build's machine, and its snapshot when saving it began but the build didn't finish.
    discardBuild: ({ buildId, name }) =>
      destroyLabelled(`${BUILD_LABEL}=${buildId}`).pipe(
        Effect.andThen(deleteSnapshot(snapshotNameOf(name, buildId))),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) => deleteSnapshot(reference).pipe(asProviderCall("deleteImage")),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runScript(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    portEndpoint,

    isPortClosed: isBoxdPortClosed,

    // boxd documents no port of its own in a machine: its agent, terminal and desktop go through
    // its API.
    reservedPorts: [],

    webhooks: Option.none(),

    labelledSandboxes: labelledMachines(SANDBOX_LABEL).pipe(
      asProviderCall("list"),
      Effect.map((machines) =>
        machines.flatMap((machine) => {
          const sandboxId = machine.labels[SANDBOX_LABEL];
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: machine.vmId }];
        }),
      ),
    ),

    checkKey,

    destroyLeaks: ({ sandboxId, keep }) =>
      labelledMachines(`${SANDBOX_LABEL}=${sandboxId}`).pipe(
        Effect.flatMap((machines) =>
          Effect.forEach(
            machines.filter((machine) => machine.vmId !== keep),
            (machine) => deleteMachine(machine.vmId),
            { discard: true },
          ),
        ),
        asProviderCall("destroyLeaks"),
      ),
  };
};
