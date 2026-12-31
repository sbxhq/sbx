import * as Crypto from "node:crypto";

import {
  type OperationId,
  Providers,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type SandboxId,
  type SandboxSize,
  uuidOf,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ndjson from "effect/encoding/Ndjson";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallFailure, type CallGuards } from "../../../external/calls.ts";
import { type ImageStep, replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  isPortClosedBy,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type PortEndpoint,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import {
  cleanupCommand,
  commandFile,
  commandScript,
  INCOMPLETE_SCRIPT_EXIT_CODE,
  runWithOutputInFile,
  shellQuote,
} from "../shell.ts";

/** Beam's webhooks tell of deployments and tasks, never of a VM: sbx reads a VM's state itself. */
export const BEAM_WEBHOOK_SETUP = WebhookSetups.Unsupported;

const BEAM_API_URL = "https://app.beam.cloud";

/**
 * Beam's statuses, in our words. sbx never stops a VM, only pauses it; one that someone stopped, or
 * whose spot capacity Beam took back, keeps its disk and starts again like a paused one.
 */
const BEAM_STATES: {
  readonly [
    BeamStatus in
      | "starting"
      | "running"
      | "stopping"
      | "stopped"
      | "pausing"
      | "paused"
      | "deleting"
      | "deleted"
      | "error"
  ]: Option.Option<ProviderSandboxState>;
} = {
  starting: Option.some(ProviderSandboxStates.Starting),
  running: Option.some(ProviderSandboxStates.Running),
  stopping: Option.some(ProviderSandboxStates.Pausing),
  stopped: Option.some(ProviderSandboxStates.Paused),
  pausing: Option.some(ProviderSandboxStates.Pausing),
  paused: Option.some(ProviderSandboxStates.Paused),
  deleting: Option.none(),
  deleted: Option.none(),
  error: Option.some(ProviderSandboxStates.Failed),
};

const BeamStatus = Schema.Literals(Record.keys(BEAM_STATES));

/** A field Beam leaves out, or answers as null, when it is empty. */
const emptyable = <A, I>(field: Schema.Codec<A, I>) => Schema.optionalKey(Schema.NullOr(field));

/** `container_id` is the VM's current boot, which commands and files go to. */
const BeamVm = Schema.Struct({
  id: Schema.String,
  status: BeamStatus,
  container_id: emptyable(Schema.String),
  metadata: emptyable(Schema.Record(Schema.String, Schema.String)),
  urls: emptyable(Schema.Record(Schema.String, Schema.String)),
  spec: Schema.Struct({ protected_ports: emptyable(Schema.Array(Schema.Int)) }),
});
type BeamVm = typeof BeamVm.Type;

const BeamVms = Schema.NullOr(Schema.Array(BeamVm));

const Workspace = Schema.Struct({ external_id: Schema.String });

const AccessToken = Schema.Struct({ token: Schema.String });

const BeamTemplate = Schema.Struct({ id: Schema.String, name: Schema.String });

const BeamTemplates = Schema.NullOr(Schema.Array(BeamTemplate));

/** The gateway API answers 200 for a refusal too, with `ok` false and why in `errorMsg`. */
const GatewayAnswer = {
  ok: Schema.optionalKey(Schema.Boolean),
  errorMsg: Schema.optionalKey(Schema.String),
};

const FileUploaded = Schema.Struct(GatewayAnswer);

/** A command Beam started; one that ended while Beam waited for it is `done`, with its output. */
const StartedCommand = Schema.Struct({
  ...GatewayAnswer,
  pid: Schema.optionalKey(Schema.Int),
  done: Schema.optionalKey(Schema.Boolean),
  exitCode: Schema.optionalKey(Schema.Int),
  stdout: Schema.optionalKey(Schema.String),
});

/** `exitCode` is negative while the command runs. */
const CommandStatus = Schema.Struct({
  ...GatewayAnswer,
  exitCode: Schema.optionalKey(Schema.Int),
});

const CommandOutput = Schema.Struct({ stdout: Schema.optionalKey(Schema.String) });

/** One line of an image build's stream; the last is `done`, with the image's id when it worked. */
const ImageBuildEvent = Schema.Struct({
  result: Schema.Struct({
    msg: Schema.optionalKey(Schema.String),
    done: Schema.optionalKey(Schema.Boolean),
    success: Schema.optionalKey(Schema.Boolean),
    imageId: Schema.optionalKey(Schema.String),
  }),
});

const VerifiedImage = Schema.Struct({
  exists: Schema.optionalKey(Schema.Boolean),
  imageId: Schema.optionalKey(Schema.String),
});

const BeamFailure = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  error_msg: Schema.optionalKey(Schema.String),
});
const decodeBeamFailure = Schema.decodeUnknownOption(Schema.fromJsonString(BeamFailure));

const ANSWER_EXCERPT_LENGTH = 500;

const failure = (
  operation: string,
  failureDetails: { readonly failure: CallFailure; readonly retryable: boolean; message: string },
) => new ProviderError({ providerId: Providers.Beam, operation, ...failureDetails });

/** The 409 Beam answers while another call on the same VM still runs; it did nothing. */
const VM_BUSY = "operation already in progress";

const failureOfAnswer = (operation: string, status: number, body: string) => {
  const beamFailure = Option.getOrElse(decodeBeamFailure(body), () => BeamFailure.make({}));
  let message =
    beamFailure.message ??
    beamFailure.error ??
    beamFailure.error_msg ??
    body.slice(0, ANSWER_EXCERPT_LENGTH);
  if (message === "") message = `Beam answered ${status}.`;
  if (status === 401) {
    return failure(operation, { failure: "unauthorized", retryable: false, message });
  }
  if (status === 402) return failure(operation, { failure: "quota", retryable: false, message });
  if (status === 404)
    return failure(operation, { failure: "not-found", retryable: false, message });
  // Retryable, but no sign Beam is unwell, so it doesn't count toward the circuit.
  if (status === 409 && message.includes(VM_BUSY)) {
    return failure(operation, { failure: "rejected", retryable: true, message });
  }
  if (status === 429 || status >= 500)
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
          message: "Beam answered in a shape sbx doesn't know.",
        }),
      ),
    );

const isNotFound = (providerError: ProviderError) => providerError.failure === "not-found";

const isProviderError = Schema.is(ProviderError);

/** How often, and how many times, a call is sent again while another one holds the VM. */
const VM_BUSY_RETRY = Duration.millis(500);
const VM_BUSY_RETRIES = 20;

/** How often sbx looks whether a command ended, and reads what it printed. */
const COMMAND_POLL = Duration.seconds(1);

/** Beam's names take 24 characters: the random end of a TypeID's suffix fits, its time doesn't. */
const beamNameOf = (id: string) => `sbx-${id.slice(-20)}`;

/** A VM's writable disk, over the image's own files. */
const DISK_SIZE = "50Gi";

/**
 * Beam's own ports in every VM: its web terminal and its sshd. 8080 is its desktop, which sbx's VMs
 * don't have.
 */
const BEAM_PORTS = [2222, 7681];

/** Not documented: Beam's answer on a real VM on 2026-12-31, about 10 seconds after the request. */
const isBeamPortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["Backend route unavailable"] },
]);

/**
 * Beam's npm package, which holds the installer of what a VM's image needs (systemd and Beam's
 * services): Beam offers it nowhere else, and starts a VM only from an image that has it.
 */
const BEAM_JS_VERSION = "1.1.7";
const BEAM_JS_SHA512 =
  "6af33cd5388c256f3bc07bb18aaae74ad560182ef7ef6a05e9d57a4e51ce13d01dd5b68dd8a4d820e8f561c5b3cc9c75f557d3702a700b584abda1e80f2558bd";

/** Run as root while Beam builds the image: Beam's installer, then the user sbx's steps run as. */
export const VM_IMAGE_COMMAND = [
  "apt-get update",
  "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl sudo",
  `curl -fsSL https://registry.npmjs.org/@beamcloud/beam-js/-/beam-js-${BEAM_JS_VERSION}.tgz -o /tmp/beam-js.tgz`,
  `echo '${BEAM_JS_SHA512}  /tmp/beam-js.tgz' | sha512sum -c -`,
  // The installer reads its files from this folder and removes it.
  "mkdir -p /tmp/beam-vm-assets",
  `tar -xzOf /tmp/beam-js.tgz package/dist/lib/resources/abstraction/vm-image-assets.js | sed -n 's/.*VM_IMAGE_ASSETS = "\\([^"]*\\)".*/\\1/p' | base64 -d | tar -xz -C /tmp/beam-vm-assets`,
  "bash /tmp/beam-vm-assets/install false",
  "rm -f /tmp/beam-js.tgz",
  `(id -u ${SANDBOX_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${SANDBOX_USER})`,
  `echo '${SANDBOX_USER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${SANDBOX_USER}`,
  `chmod 440 /etc/sudoers.d/${SANDBOX_USER}`,
].join(" && ");

const vmImageRequestOf = (image: string) => ({
  python_version: "python3",
  ignore_python: true,
  build_steps: [{ type: "shell", command: VM_IMAGE_COMMAND }],
  existing_image_uri: image,
});

const vmPath = (externalId: string, action = "") => `/${encodeURIComponent(externalId)}${action}`;

/** A gateway answer that says `ok: false` as the failure it is. */
const accepted = <A extends { readonly ok?: boolean; readonly errorMsg?: string }>(answer: A) => {
  if (answer.ok === true) return Effect.succeed(answer);
  return Effect.fail(
    failure("exec", {
      failure: "rejected",
      retryable: true,
      message: answer.errorMsg ?? "Beam refused the command.",
    }),
  );
};

/**
 * Beam as a provider, through its HTTP API: distilled has no Beam SDK. Sandboxes are Beam's
 * persistent VMs, whose pause keeps memory and disk, resumed in place; sbx turns off Beam's own idle
 * sleep. A command's script is uploaded to a file, since a command takes no stdin. Images are Beam's
 * VM templates: a build replays sbx's steps in a VM labelled with the build and saves its disk.
 * Ports are published behind the VM's traffic token.
 */
export const BeamClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const asProviderCall = providerCalls(Providers.Beam, Context.empty(), configuration.callGuards);
  const apiUrl = `${configuration.apiUrl ?? BEAM_API_URL}/api/v1`;

  /** Sends one request with the key; a status other than 2xx is a `ProviderError`. */
  const send = (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, ProviderError> =>
    configuration.httpClient
      .execute(
        request.pipe(
          HttpClientRequest.prependUrl(apiUrl),
          HttpClientRequest.bearerToken(configuration.apiKey),
        ),
      )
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
                Effect.fail(failureOfAnswer(operation, response.status, body)),
              ),
            ),
        ),
      );

  let knownWorkspaceId = Option.none<string>();
  /** The key's workspace, which every VM path names: a key is of one workspace, so it is read once. */
  const workspaceIdOf = Effect.fnUntraced(function* (operation: string) {
    if (Option.isSome(knownWorkspaceId)) return knownWorkspaceId.value;
    const workspace = yield* send(operation, HttpClientRequest.get("/workspace/current")).pipe(
      Effect.flatMap(decoded(operation, Workspace)),
    );
    knownWorkspaceId = Option.some(workspace.external_id);
    return workspace.external_id;
  });

  /** A request to the VM API, sent again for a while when another call holds the VM. */
  const sendToVms = (
    operation: string,
    path: string,
    makeRequest: (url: string) => HttpClientRequest.HttpClientRequest,
  ) =>
    workspaceIdOf(operation).pipe(
      Effect.flatMap((workspaceId) =>
        send(operation, makeRequest(`/vm/${encodeURIComponent(workspaceId)}${path}`)),
      ),
      Effect.retry({
        schedule: Schedule.spaced(VM_BUSY_RETRY),
        times: VM_BUSY_RETRIES,
        while: (providerError) => providerError.message.includes(VM_BUSY),
      }),
    );

  const postToVm = (operation: string, externalId: string, action: string, body: object = {}) =>
    sendToVms(operation, vmPath(externalId, action), (url) =>
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    );

  const getVm = (operation: string, externalId: string) =>
    sendToVms(operation, vmPath(externalId), HttpClientRequest.get).pipe(
      Effect.flatMap(decoded(operation, BeamVm)),
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<BeamVm>())),
    );

  /** The workspace's VMs that aren't gone, in any state, with `label` in their metadata if given. */
  const listVms = (operation: string, label?: Readonly<Record<string, string>>) =>
    sendToVms(operation, "", (url) => {
      const request = HttpClientRequest.get(url).pipe(HttpClientRequest.setUrlParam("all", "true"));
      if (label === undefined) return request;
      return HttpClientRequest.setUrlParam(request, "metadata", JSON.stringify(label));
    }).pipe(
      Effect.flatMap(decoded(operation, BeamVms)),
      Effect.map((beamVms) =>
        (beamVms ?? []).filter((beamVm) => Option.isSome(BEAM_STATES[beamVm.status])),
      ),
    );

  const deleteVm = (operation: string, externalId: string) =>
    sendToVms(operation, vmPath(externalId), HttpClientRequest.delete).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  /** Creates a VM and answers once its commands can run. */
  const createVm = (
    operation: string,
    input: {
      readonly name: string;
      readonly requestId: string;
      readonly label: Readonly<Record<string, string>>;
      readonly size: SandboxSize;
      readonly source: { readonly template: string } | { readonly imageId: string };
    },
  ) => {
    const spec = {
      cpu: SANDBOX_SIZES[input.size].cpu * 1000,
      memory: SANDBOX_SIZES[input.size].memoryMegabytes,
      ssh: false,
      desktop: false,
      // sbx pauses an unused sandbox itself, and only sbx wakes it.
      idle_timeout: 0,
      auto_resume: false,
    };
    const body = { name: input.name, request_id: input.requestId, metadata: input.label };
    let source: object = { spec, ...input.source };
    if ("imageId" in input.source) {
      source = { spec: { ...spec, disk_size: DISK_SIZE, image_id: input.source.imageId } };
    }
    return sendToVms(operation, "", (url) =>
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.setUrlParam("wait", "exec"),
        HttpClientRequest.bodyJsonUnsafe({ ...body, ...source }),
      ),
    ).pipe(Effect.flatMap(decoded(operation, BeamVm)));
  };

  /** The VM's current boot, which its commands and files go to. */
  const containerIdOf = Effect.fnUntraced(function* (operation: string, externalId: string) {
    const beamVm = yield* getVm(operation, externalId);
    if (Option.isNone(beamVm)) {
      return yield* failure(operation, {
        failure: "not-found",
        retryable: false,
        message: `Beam has no VM ${externalId}.`,
      });
    }
    const { status, container_id: containerId } = beamVm.value;
    // Retryable, but no sign Beam is unwell, so it doesn't count toward the circuit.
    if (status !== "running" || (containerId ?? "") === "") {
      return yield* failure(operation, {
        failure: "rejected",
        retryable: true,
        message: `The VM is ${status} and takes no commands yet.`,
      });
    }
    return containerId ?? "";
  });

  /**
   * Runs a script with `bash -lc` as the sandbox user and waits for it. The script is uploaded to a
   * file only root reads, handed to the sandbox user and deleted as the command opens it. Beam waits
   * for a short command itself; a longer one, or one whose output is followed, is polled.
   */
  const runCommand = Effect.fnUntraced(function* (
    externalId: string,
    script: string,
    timeout: Duration.Duration,
    onOutput?: (outputTail: string) => void,
  ) {
    const containerId = yield* containerIdOf("exec", externalId);
    const podPath = `/gateway/pods/${encodeURIComponent(containerId)}`;
    const { path, command } = commandFile(script, timeout);
    const asSandboxUser = [
      `chown ${SANDBOX_USER}: ${shellQuote(path)} || exit ${INCOMPLETE_SCRIPT_EXIT_CODE}`,
      runWithOutputInFile({
        run: `sudo -n -u ${SANDBOX_USER} -H -- ${command} </dev/null`,
        tailBytes: OUTPUT_TAIL_CHARACTERS * 4,
        live: onOutput !== undefined,
      }),
    ].join("\n");
    const start = (shellCommand: string, wait: boolean) =>
      send(
        "exec",
        HttpClientRequest.post(`${podPath}/exec`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ command: shellCommand, cwd: "/", wait }),
        ),
      ).pipe(Effect.flatMap(decoded("exec", StartedCommand)), Effect.flatMap(accepted));
    const readOutput = (pid: number) =>
      send(
        "exec",
        HttpClientRequest.get(`${podPath}/stdout`).pipe(
          HttpClientRequest.setUrlParam("pid", String(pid)),
        ),
      ).pipe(
        Effect.flatMap(decoded("exec", CommandOutput)),
        Effect.map(({ stdout }) => stdout ?? ""),
      );

    return yield* Effect.gen(function* () {
      yield* send(
        "exec",
        HttpClientRequest.post(`${podPath}/files/upload`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            containerPath: path,
            mode: 0o600,
            data: Buffer.from(script).toString("base64"),
          }),
        ),
      ).pipe(Effect.flatMap(decoded("exec", FileUploaded)), Effect.flatMap(accepted));
      const started = yield* start(`bash -c ${shellQuote(asSandboxUser)}`, onOutput === undefined);
      if (started.done === true) {
        return {
          exitCode: started.exitCode ?? 0,
          outputTail: outputTailOf(started.stdout ?? ""),
        };
      }
      const pid = started.pid ?? 0;
      let output = "";
      const readNewOutput = readOutput(pid).pipe(
        Effect.map((newOutput) => {
          output = outputTailOf(output + newOutput);
          onOutput?.(output);
        }),
      );
      while (true) {
        const { exitCode } = yield* send(
          "exec",
          HttpClientRequest.get(`${podPath}/status`).pipe(
            HttpClientRequest.setUrlParam("pid", String(pid)),
          ),
        ).pipe(Effect.flatMap(decoded("exec", CommandStatus)), Effect.flatMap(accepted));
        yield* readNewOutput;
        if (exitCode !== undefined && exitCode >= 0) return { exitCode, outputTail: output };
        yield* Effect.sleep(COMMAND_POLL);
      }
    }).pipe(Effect.onError(() => cleanupCommand(start(`rm -f ${shellQuote(path)}`, false))));
  });

  /** The port's URL, published behind the VM's traffic token the first time it is asked for. */
  const protectedPort = Effect.fnUntraced(function* (input: {
    readonly externalId: string;
    readonly port: number;
  }) {
    const { externalId, port } = input;
    let beamVm = Option.getOrUndefined(yield* getVm("portEndpoint", externalId));
    if (beamVm?.spec.protected_ports?.includes(port) !== true) {
      beamVm = yield* postToVm("portEndpoint", externalId, "/expose", {
        port,
        protected: true,
      }).pipe(Effect.flatMap(decoded("portEndpoint", BeamVm)));
    }
    const origin = beamVm.urls?.[String(port)];
    if (origin === undefined) {
      return yield* failure("portEndpoint", {
        failure: "unknown",
        retryable: false,
        message: `Beam answered port ${port} without its URL.`,
      });
    }
    const { token } = yield* postToVm("portEndpoint", externalId, "/access-token").pipe(
      Effect.flatMap(decoded("portEndpoint", AccessToken)),
    );
    const portEndpoint: PortEndpoint = {
      origin: Redacted.make(new URL(origin).origin),
      // PreviewProxy compares header names in lowercase.
      headers: { "x-beam-vm-token": Redacted.make(token) },
      cookies: {},
    };
    return portEndpoint;
  });

  /** Beam holds a pause's answer until it is saved, so one already under way isn't asked again. */
  const pause = Effect.fnUntraced(function* (externalId: string) {
    const beamVm = yield* getVm("pause", externalId);
    const state = Option.flatMap(beamVm, ({ status }) => BEAM_STATES[status]);
    if (Option.contains(state, ProviderSandboxStates.Paused)) return;
    if (Option.contains(state, ProviderSandboxStates.Pausing)) return;
    yield* postToVm("pause", externalId, "/pause");
  });

  /** A resume sent again may find the VM running already, or on its way there. */
  const resume = Effect.fnUntraced(function* (externalId: string) {
    const beamVm = yield* getVm("resume", externalId);
    const state = Option.flatMap(beamVm, ({ status }) => BEAM_STATES[status]);
    if (Option.contains(state, ProviderSandboxStates.Running)) return externalId;
    if (Option.contains(state, ProviderSandboxStates.Starting)) return externalId;
    yield* sendToVms("resume", vmPath(externalId, "/start"), (url) =>
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.setUrlParam("wait", "exec"),
        HttpClientRequest.bodyJsonUnsafe({}),
      ),
    );
    return externalId;
  });

  const destroyLeaks = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly keep?: string;
  }) {
    const labelled = yield* listVms("list", { [SANDBOX_LABEL]: input.sandboxId });
    yield* Effect.forEach(
      labelled.filter((beamVm) => beamVm.id !== input.keep),
      (leak) => deleteVm("destroy", leak.id),
      { discard: true },
    );
  });

  const templatesNamed = (operation: string, templateName: string) =>
    sendToVms(operation, "/artifacts/template", HttpClientRequest.get).pipe(
      Effect.flatMap(decoded(operation, BeamTemplates)),
      Effect.map((beamTemplates) =>
        (beamTemplates ?? []).filter((beamTemplate) => beamTemplate.name === templateName),
      ),
    );

  const deleteTemplate = (operation: string, templateId: string) =>
    sendToVms(
      operation,
      `/artifacts/template/${encodeURIComponent(templateId)}`,
      HttpClientRequest.delete,
    ).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
    );

  const deleteBuildVms = Effect.fnUntraced(function* (operation: string, buildId: string) {
    const buildVms = yield* listVms(operation, { [BUILD_LABEL]: buildId });
    yield* Effect.forEach(buildVms, (buildVm) => deleteVm(operation, buildVm.id), {
      discard: true,
    });
  });

  /**
   * The public image with what Beam's VMs need, built by Beam once: an image with the same steps is
   * found again. Its one step is sbx's own, so a failure is Beam's, not the recipe's.
   */
  const vmImageIdOf = Effect.fnUntraced(function* (
    image: string,
    log: (text: string) => Effect.Effect<void>,
  ) {
    const imageRequest = vmImageRequestOf(image);
    const verified = yield* send(
      "buildImage",
      HttpClientRequest.post("/gateway/images/verify-build").pipe(
        HttpClientRequest.bodyJsonUnsafe({ ...imageRequest, force_rebuild: false }),
      ),
    ).pipe(Effect.flatMap(decoded("buildImage", VerifiedImage)));
    if (verified.exists === true && verified.imageId !== undefined) return verified.imageId;
    yield* log(`▸ preparing ${image} for Beam's VMs\n`);
    const response = yield* send(
      "buildImage",
      HttpClientRequest.post("/gateway/images/build").pipe(
        HttpClientRequest.bodyJsonUnsafe(imageRequest),
      ),
    );
    const lastEvent = yield* response.stream.pipe(
      Stream.pipeThroughChannel(Ndjson.decodeSchema(ImageBuildEvent)({ ignoreEmptyLines: true })),
      Stream.tap((buildEvent) => log(buildEvent.result.msg ?? "")),
      Stream.runLast,
      Effect.mapError((streamError) => {
        if (isProviderError(streamError)) return streamError;
        return failure("buildImage", {
          failure: "unavailable",
          retryable: true,
          message: `The image build's log stream broke (${streamError._tag}).`,
        });
      }),
    );
    const lastProgress = Option.getOrUndefined(lastEvent)?.result;
    if (lastProgress?.success !== true || lastProgress.imageId === undefined) {
      return yield* failure("buildImage", {
        failure: "unavailable",
        retryable: true,
        message: `Beam couldn't prepare ${image} for its VMs: ${lastProgress?.msg ?? "the build ended early"}`,
      });
    }
    return lastProgress.imageId;
  });

  /**
   * Replays the steps in a VM labelled with the build and saves its disk as a template named after
   * the build. A retry first looks for the template an earlier attempt saved, and otherwise starts
   * over. The build's VMs are deleted however it ends.
   */
  const buildInVm = Effect.fnUntraced(
    function* (input: {
      readonly buildId: string;
      readonly from: ImageSource;
      readonly steps: ReadonlyArray<ImageStep>;
      readonly size: SandboxSize;
      readonly log: (text: string) => Effect.Effect<void>;
    }) {
      const templateName = beamNameOf(input.buildId);
      const [saved] = yield* templatesNamed("buildImage", templateName);
      if (saved !== undefined) return ImageBuild.cases.Built.make({ reference: saved.id });
      // A build that was cut off (a crash, a deadline) may have left its VM behind.
      yield* deleteBuildVms("buildImage", input.buildId);
      const source = yield* ImageSource.$match(input.from, {
        PublicImage: ({ image }) =>
          vmImageIdOf(image, input.log).pipe(Effect.map((imageId) => ({ imageId }))),
        BuiltImage: ({ reference }) => Effect.succeed({ template: reference }),
      });
      const buildVm = yield* createVm("buildImage", {
        // Beam names it: a retry's VM can't take the name of one still being deleted.
        name: "",
        requestId: Crypto.randomUUID(),
        label: { [BUILD_LABEL]: input.buildId },
        size: input.size,
        source,
      });
      yield* input.log(`Beam VM ${buildVm.id}\n`);
      const runStep = (
        command: string,
        cwd: string | undefined,
        onOutput: (outputTail: string) => void,
      ) =>
        runCommand(
          buildVm.id,
          commandScript({ command, cwd }),
          Duration.minutes(BUILD_TIMEOUT_MINUTES),
          onOutput,
        );
      const stepFailure = yield* replayImageSteps(input.steps, runStep, input.log);
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* input.log(`▸ saving template ${templateName}\n`);
      // The template is of the disk alone, so what the guest still holds in memory goes there first.
      yield* runCommand(buildVm.id, commandScript({ command: "sync" }), Duration.minutes(5));
      const beamTemplate = yield* postToVm("buildImage", buildVm.id, "/template", {
        name: templateName,
        description: "",
      }).pipe(Effect.flatMap(decoded("buildImage", BeamTemplate)));
      return ImageBuild.cases.Built.make({ reference: beamTemplate.id });
    },
    (build, input) =>
      build.pipe(Effect.ensuring(deleteBuildVms("buildImage", input.buildId).pipe(Effect.ignore))),
  );

  const discardBuild = Effect.fnUntraced(function* ({ buildId }: { readonly buildId: string }) {
    yield* deleteBuildVms("discardBuild", buildId);
    const beamTemplates = yield* templatesNamed("discardBuild", beamNameOf(buildId));
    yield* Effect.forEach(
      beamTemplates,
      (beamTemplate) => deleteTemplate("discardBuild", beamTemplate.id),
      { discard: true },
    );
  });

  const create = (input: {
    readonly sandboxId: SandboxId;
    readonly operationId: OperationId;
    readonly image: string;
    readonly size: SandboxSize;
  }) =>
    createVm("create", {
      name: beamNameOf(input.operationId),
      requestId: uuidOf(input.operationId),
      label: { [SANDBOX_LABEL]: input.sandboxId },
      size: input.size,
      source: { template: input.image },
    }).pipe(Effect.map(({ id }) => id));

  return {
    providerId: Providers.Beam,

    webhooks: Option.none(),

    // Beam answers a create sent again with the same `request_id` with the VM the first one made.
    create: (input) => create(input).pipe(asProviderCall("create", CREATE_TIMEOUT)),

    state: (externalId) =>
      getVm("state", externalId).pipe(
        Effect.map(Option.flatMap((beamVm) => BEAM_STATES[beamVm.status])),
        asProviderCall("state"),
      ),

    pause: (externalId) => pause(externalId).pipe(asProviderCall("pause", CREATE_TIMEOUT)),

    // When no host can restore the memory, Beam starts the VM from its paused disk instead.
    resume: ({ externalId }) => resume(externalId).pipe(asProviderCall("resume", CREATE_TIMEOUT)),

    destroy: (externalId) => deleteVm("destroy", externalId).pipe(asProviderCall("destroy")),

    destroyLeaks: (input) => destroyLeaks(input).pipe(asProviderCall("destroyLeaks")),

    labelledSandboxes: listVms("list").pipe(
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((beamVm) => {
          const sandboxId = beamVm.metadata?.[SANDBOX_LABEL];
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: beamVm.id }];
        }),
      ),
    ),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    buildImage: (input) =>
      buildInVm(input).pipe(asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES))),

    discardBuild: (input) => discardBuild(input).pipe(asProviderCall("discardBuild")),

    deleteImage: (reference) =>
      deleteTemplate("deleteImage", reference).pipe(asProviderCall("deleteImage")),

    portEndpoint: (input) => protectedPort(input).pipe(asProviderCall("portEndpoint")),

    isPortClosed: isBeamPortClosed,

    reservedPorts: BEAM_PORTS,

    checkKey: listVms("checkKey").pipe(Effect.asVoid, asProviderCall("checkKey")),
  };
};
