import * as Crypto from "node:crypto";

import * as Daytona from "@distilled.cloud/daytona";
import * as DaytonaFileSystem from "@distilled.cloud/daytona/file_system";
import * as DaytonaProcess from "@distilled.cloud/daytona/process";
import * as DaytonaSandbox from "@distilled.cloud/daytona/sandbox";
import * as DaytonaSnapshots from "@distilled.cloud/daytona/snapshots";
import { SANDBOX_SIZES, Providers, WebhookSetups } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import { providerCalls } from "../ProviderError.ts";
import { dockerfileOf, type ImageStep, replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  type ProviderSandboxState,
  type DeliveryCheck,
  DeliveryChecks,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  ProviderEventRejected,
  ProviderSandboxObservations,
  ProviderSandboxStates,
  type ProviderClient,
  isPortClosedBy,
  SANDBOX_LABEL,
  startingPhaseOf,
  type WebhookDelivery,
} from "../ProviderClient.ts";
import { cleanupCommand, commandFile, commandScript, shellQuote } from "../shell.ts";
import { sameSignature } from "../signatures.ts";

/** The toolbox session sbx runs commands in; each runs in its own `bash -lc`, so none leaks into another. */
const SESSION_ID = "sbx";

/** How often a build looks whether Daytona has finished its snapshot. */
const BUILD_POLL = Duration.seconds(2);

/** A snapshot's states that end its build. */
const isBuildOver = Schema.is(Schema.Literals(["active", "error", "build_failed"]));

/** How often a build looks whether its sandbox has started. */
const BUILD_SANDBOX_POLL = Duration.seconds(1);

class SandboxDidNotStart extends Schema.TaggedError<SandboxDidNotStart>()("SandboxDidNotStart", {
  message: Schema.String,
}) {}

/** How often `exec` looks whether a command has ended. */
const COMMAND_POLL = Duration.seconds(1);

const tailCommandOf = (outputPath: string) => `tail -c ${OUTPUT_TAIL_CHARACTERS * 4} ${outputPath}`;

/** The operator adds sbx's endpoint in Daytona's dashboard and pastes its secret into sbx. */
export const DAYTONA_WEBHOOK_SETUP = WebhookSetups.Manual;

/**
 * How long a Daytona sandbox runs without activity before Daytona stops it, in minutes: a backstop,
 * since sbx pauses a sandbox once its own TTL has passed unused.
 */
const AUTO_STOP_MINUTES = 24 * 60;

/** Stopped and archived sandboxes both start again, so both read as `paused`. */
const DAYTONA_STATES: {
  readonly [DaytonaState in DaytonaSandbox.SandboxState]: Option.Option<ProviderSandboxState>;
} = {
  creating: Option.some(ProviderSandboxStates.Starting),
  restoring: Option.some(ProviderSandboxStates.Starting),
  pending_build: Option.some(ProviderSandboxStates.Starting),
  building_snapshot: Option.some(ProviderSandboxStates.Starting),
  pulling_snapshot: Option.some(ProviderSandboxStates.Starting),
  starting: Option.some(ProviderSandboxStates.Starting),
  resuming: Option.some(ProviderSandboxStates.Starting),
  // Daytona can't tell yet; the wait for a state reads it again until it can.
  unknown: Option.some(ProviderSandboxStates.Starting),
  started: Option.some(ProviderSandboxStates.Running),
  // Daytona resizes and snapshots stopped sandboxes too, so these don't say it runs; the
  // operation's wait reads again until they are over.
  resizing: Option.some(ProviderSandboxStates.Starting),
  snapshotting: Option.some(ProviderSandboxStates.Starting),
  forking: Option.some(ProviderSandboxStates.Running),
  stopping: Option.some(ProviderSandboxStates.Pausing),
  archiving: Option.some(ProviderSandboxStates.Pausing),
  pausing: Option.some(ProviderSandboxStates.Pausing),
  stopped: Option.some(ProviderSandboxStates.Paused),
  archived: Option.some(ProviderSandboxStates.Paused),
  paused: Option.some(ProviderSandboxStates.Paused),
  error: Option.some(ProviderSandboxStates.Failed),
  build_failed: Option.some(ProviderSandboxStates.Failed),
  destroying: Option.none(),
  destroyed: Option.none(),
};

const stateOf = (sandbox: { readonly state?: DaytonaSandbox.SandboxState | undefined }) =>
  Option.flatMap(
    Option.fromUndefinedOr(sandbox.state),
    (daytonaState) => DAYTONA_STATES[daytonaState],
  );

const isIn = (providerSandboxState: ProviderSandboxState) => (sandbox: DaytonaSandbox.Sandbox2) =>
  Option.contains(stateOf(sandbox), providerSandboxState);

/**
 * Daytona refuses a start, stop or delete while it is changing the sandbox's state itself (an idle
 * auto-stop takes a second or two): "Sandbox state change in progress".
 */
const isStateChangeInProgress = (error: { readonly _tag: string; readonly message: string }) =>
  // oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list Conflict, so neither catchTag nor a guard can name it
  error._tag === "Conflict" && error.message.includes("state change in progress");

const STATE_CHANGE_RETRY = Schedule.spaced("500 millis").pipe(
  Schedule.upTo({ duration: "20 seconds" }),
);

const retryWhileChangingState = <
  A,
  E extends { readonly _tag: string; readonly message: string },
  R,
>(
  daytonaCall: Effect.Effect<A, E, R>,
) =>
  // oxlint-disable-next-line sbx/no-provider-state-polling -- retries a request Daytona refuses while it changes the sandbox's state, so the request is sent; the operation still waits for the state
  daytonaCall.pipe(Effect.retry({ schedule: STATE_CHANGE_RETRY, while: isStateChangeInProgress }));

/** Svix signs each attempt's timestamp; an attempt older than this is refused, as Svix advises. */
const SIGNATURE_TOLERANCE = Duration.minutes(5);

const SVIX_SECRET_PREFIX = "whsec_";

/** Svix's signature: base64 HMAC-SHA256 over `<message id>.<timestamp>.<raw body>`. */
const svixSignatureOf = (
  signingSecret: Redacted.Redacted,
  messageId: string,
  timestamp: string,
  body: string,
) =>
  Crypto.createHmac(
    "sha256",
    Buffer.from(Redacted.value(signingSecret).replace(SVIX_SECRET_PREFIX, ""), "base64"),
  )
    .update(`${messageId}.${timestamp}.${body}`)
    .digest("base64");

const DaytonaState = Schema.Literals(Record.keys(DAYTONA_STATES));

/**
 * States that don't say whether the sandbox runs: Daytona resizes and snapshots stopped sandboxes
 * too. The operation's wait reads them as `starting`; an event in one of them is skipped.
 */
const isUnsettled = Schema.is(DaytonaState.pick(["unknown", "resizing", "snapshotting"]));

const PREVIEW_TOKEN_HEADER = "x-daytona-preview-token";

/** Daytona shows a browser a warning page before a preview unless this header is set. */
const SKIP_PREVIEW_WARNING_HEADER = "x-daytona-skip-preview-warning";

const isDaytonaPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: [] }]);

/** The terminal, the toolbox (which runs commands) and the recordings: the token opens them too. */
const DAYTONA_PORTS = [22_222, 2280, 33_333];

/** Daytona's events carry no labels, so sbx finds the sandbox by the VM's id. */
const DaytonaWebhookPayload = Schema.Struct({
  event: Schema.Literals(["sandbox.created", "sandbox.state.updated"]),
  id: Schema.String,
  newState: Schema.optional(DaytonaState),
  state: Schema.optional(DaytonaState),
});
const decodeDaytonaWebhookPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(DaytonaWebhookPayload),
);

const rejected = (failedDeliveryCheck: DeliveryCheck, message: string) =>
  new ProviderEventRejected({ providerId: Providers.Daytona, failedDeliveryCheck, message });

const readDaytonaEvent = Effect.fnUntraced(function* (webhookDelivery: WebhookDelivery) {
  const header = (name: string) =>
    Option.getOrElse(Headers.get(webhookDelivery.headers, name), () => "");
  const messageId = header("svix-id");
  const timestamp = header("svix-timestamp");
  const signedAt = Number(timestamp) * 1000;
  if (
    timestamp === "" ||
    !Number.isFinite(signedAt) ||
    Math.abs(webhookDelivery.receivedAt - signedAt) > Duration.toMillis(SIGNATURE_TOLERANCE)
  ) {
    return yield* rejected(
      DeliveryChecks.Timestamp,
      "The delivery's svix-timestamp is missing or too old.",
    );
  }
  const expected = svixSignatureOf(
    webhookDelivery.signingSecret,
    messageId,
    timestamp,
    webhookDelivery.body,
  );
  // Svix sends `v1,<signature>` once per secret it signs with, separated by spaces.
  const signatures = header("svix-signature")
    .split(" ")
    .filter((versioned) => versioned.startsWith("v1,"))
    .map((versioned) => versioned.slice("v1,".length));
  if (messageId === "" || !signatures.some((signature) => sameSignature(signature, expected))) {
    return yield* rejected(
      DeliveryChecks.Signature,
      "The svix-signature doesn't match the webhook's signing secret.",
    );
  }
  const payload = decodeDaytonaWebhookPayload(webhookDelivery.body);
  if (Option.isNone(payload)) return Option.none();
  const daytonaState = payload.value.newState ?? payload.value.state;
  if (daytonaState === undefined || isUnsettled(daytonaState)) return Option.none();
  const providerSandboxState = DAYTONA_STATES[daytonaState];
  return Option.some({
    eventId: messageId,
    sandboxId: null,
    externalId: payload.value.id,
    // `destroying` and `destroyed`: the sandbox is going or gone.
    state: Option.getOrElse(providerSandboxState, () => ProviderSandboxObservations.Gone),
  });
});

const getSandbox = (externalId: string) =>
  DaytonaSandbox.getSandbox({ sandboxIdOrName: externalId });

// A delete of a sandbox already being deleted is refused as a state change in progress; that
// counts as done. Another change in progress is waited out.
const deleteSandbox = (externalId: string) =>
  DaytonaSandbox.deleteSandbox({ sandboxIdOrName: externalId }).pipe(
    Effect.asVoid,
    Effect.catchTag("Conflict", (conflict) =>
      getSandbox(externalId).pipe(
        Effect.flatMap((sandbox) => {
          // `destroying` and `destroyed` read as gone.
          if (Option.isNone(stateOf(sandbox))) return Effect.void;
          return Effect.fail(conflict);
        }),
      ),
    ),
    retryWhileChangingState,
    Effect.catchTag("SandboxNotFound", () => Effect.void),
  );

/** Removes a snapshot by its name; one that is gone succeeds. */
const removeSnapshot = (snapshotName: string) =>
  DaytonaSnapshots.getSnapshot({ id: snapshotName }).pipe(
    Effect.flatMap((snapshot) => DaytonaSnapshots.removeSnapshot({ id: snapshot.id })),
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );

/** The sandboxes a build started, by its label, so a build cut off before deleting its own goes too. */
const deleteBuildSandboxes = (buildId: string) =>
  DaytonaSandbox.listSandboxes.items({ labels: JSON.stringify({ [BUILD_LABEL]: buildId }) }).pipe(
    Stream.runCollect,
    Effect.flatMap((buildSandboxes) =>
      Effect.forEach(buildSandboxes, (buildSandbox) => deleteSandbox(buildSandbox.id), {
        discard: true,
      }),
    ),
  );

const untilStarted = (externalId: string) =>
  getSandbox(externalId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(BUILD_SANDBOX_POLL),
      // oxlint-disable-next-line sbx/no-provider-state-polling -- the build's own sandbox, which buildImage runs its steps in
      until: (sandbox) => !isIn(ProviderSandboxStates.Starting)(sandbox),
    }),
    Effect.flatMap((sandbox) => {
      if (isIn(ProviderSandboxStates.Running)(sandbox)) return Effect.void;
      return Effect.fail(
        new SandboxDidNotStart({
          message: `The sandbox ended in ${sandbox.state}, not started.`,
        }),
      );
    }),
  );

/** The disk, in GiB, of a snapshot and every sandbox started from it. */
const SNAPSHOT_DISK_GIB = 10;

/**
 * Pauses by stopping, which keeps the disk but not memory: Daytona's own pause is for VM sandboxes
 * only. A create is named after its operation id, and Daytona refuses a name in use, so a retried
 * create finds the first one.
 */
export const DaytonaClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const credentials = Effect.succeed({
    apiKey: configuration.apiKey,
    apiBaseUrl: configuration.apiUrl ?? Daytona.DEFAULT_API_BASE_URL,
    analyticsBaseUrl: Daytona.DEFAULT_ANALYTICS_BASE_URL,
    toolboxBaseUrl: Daytona.DEFAULT_TOOLBOX_BASE_URL,
  });
  /**
   * The toolbox's calls address one sandbox through the credentials, at the toolbox URL the
   * sandbox reports: it depends on the sandbox's region (an `eu` sandbox answers at
   * `proxy.app-eu.daytona.io`, not the default `proxy.app.daytona.io`).
   */
  const inSandbox =
    (externalId: string) =>
    <A, E, R>(toolboxCall: Effect.Effect<A, E, R>) =>
      getSandbox(externalId).pipe(
        Effect.flatMap((sandbox) =>
          toolboxCall.pipe(
            Effect.provideService(
              Daytona.Credentials,
              Effect.map(credentials, (sandboxCredentials) => ({
                ...sandboxCredentials,
                toolboxBaseUrl: `${sandbox.toolboxProxyUrl}/${externalId}`,
                sandboxId: externalId,
              })),
            ),
          ),
        ),
      );
  const asProviderCall = providerCalls(
    Providers.Daytona,
    Context.make(Daytona.Credentials, credentials).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  /**
   * What a snapshot's build printed, by the snapshot's id (this endpoint takes no name). Daytona serves it at a URL of its own, read with the API key;
   * the log is a convenience, so failing to read it doesn't fail the build.
   */
  const snapshotBuildLog = (snapshotId: string) =>
    DaytonaSnapshots.getSnapshotBuildLogsUrl({ id: snapshotId }).pipe(
      Effect.flatMap(({ url }) =>
        configuration.httpClient.get(url, {
          headers: { authorization: `Bearer ${Redacted.value(configuration.apiKey)}` },
        }),
      ),
      Effect.flatMap((response) => response.text),
      Effect.option,
    );

  const destroy = (externalId: string) => deleteSandbox(externalId).pipe(asProviderCall("destroy"));

  /**
   * Runs a script in the sandbox's toolbox session and polls it until it ends, so a long build
   * doesn't hold one request open. Daytona keeps a command's arguments, so the script is uploaded
   * to a file the command deletes as it opens it (`commandFile`). Daytona keeps a command's whole
   * output and answers it in one response, so only its end leaves the sandbox: through `tail`, with
   * the command's own exit code.
   */
  const runCommand = Effect.fnUntraced(
    function* (
      _externalId: string,
      script: string,
      timeout: Duration.Duration,
      onOutput?: (outputTail: string) => void,
    ) {
      const { path, command } = commandFile(script, timeout);
      yield* DaytonaFileSystem.uploadFile({ path, body: script }).pipe(
        Effect.onError(() => cleanupCommand(DaytonaFileSystem.deleteFile({ path }))),
      );
      yield* DaytonaProcess.createSession({ sessionId: SESSION_ID }).pipe(
        Effect.catchTag("Conflict", () => Effect.void),
      );
      const outputPath = `/tmp/sbx-output-${Crypto.randomUUID()}`;
      let run = `${command} 2>&1 | tail -c ${OUTPUT_TAIL_CHARACTERS * 4}; exit "\${PIPESTATUS[0]}"`;
      if (onOutput !== undefined) {
        run = [
          `${command} >${outputPath} 2>&1`,
          "status=$?",
          tailCommandOf(outputPath),
          `rm -f ${outputPath}`,
          'exit "$status"',
        ].join("\n");
      }
      // A second command reads the output so far, since Daytona answers only a command's whole log.
      const readOutputSoFar = Effect.suspend(() => {
        if (onOutput === undefined) return Effect.void;
        return DaytonaProcess.executeCommand({ command: tailCommandOf(outputPath) }).pipe(
          Effect.tap((tailRead) =>
            Effect.sync(() => {
              if (tailRead.exitCode === 0) onOutput(outputTailOf(tailRead.result));
            }),
          ),
          Effect.ignore,
        );
      });
      const { cmdId } = yield* DaytonaProcess.sessionExecuteCommand({
        sessionId: SESSION_ID,
        command: `bash -c ${shellQuote(run)}`,
        runAsync: true,
      }).pipe(Effect.onError(() => cleanupCommand(DaytonaFileSystem.deleteFile({ path }))));
      const { exitCode = -1 } = yield* DaytonaProcess.getSessionCommand({
        sessionId: SESSION_ID,
        commandId: cmdId,
      }).pipe(
        Effect.tap((commandStatus) => {
          if (commandStatus.exitCode !== undefined) return Effect.void;
          return readOutputSoFar;
        }),
        Effect.repeat({
          schedule: Schedule.spaced(COMMAND_POLL),
          // oxlint-disable-next-line sbx/no-provider-state-polling -- a command's exit, not the VM's state
          until: (commandStatus) => commandStatus.exitCode !== undefined,
        }),
      );
      const logs = yield* DaytonaProcess.getSessionCommandLogs({
        sessionId: SESSION_ID,
        commandId: cmdId,
      });
      return { exitCode, outputTail: outputTailOf(logs.stdout + logs.stderr) };
    },
    (toolboxCall, externalId) => inSandbox(externalId)(toolboxCall),
  );

  /**
   * Waits for a snapshot's build to end, logging its states and what it prints; one that failed is
   * removed.
   */
  const snapshotOutcome = Effect.fnUntraced(function* (
    snapshotName: string,
    log: (text: string) => Effect.Effect<void>,
  ) {
    let loggedState = "";
    let loggedCharacters = 0;
    /** Whole lines only while it builds: a secret cut in two would pass the log's redaction. */
    const logBuildOutput = Effect.fnUntraced(function* (snapshotId: string, isOver: boolean) {
      const buildLog = Option.getOrElse(yield* snapshotBuildLog(snapshotId), () => "");
      let end = buildLog.length;
      if (!isOver) end = buildLog.lastIndexOf("\n") + 1;
      if (end <= loggedCharacters) return;
      const newOutput = buildLog.slice(loggedCharacters, end);
      loggedCharacters = end;
      yield* log(newOutput);
    });
    const snapshot = yield* DaytonaSnapshots.getSnapshot({ id: snapshotName }).pipe(
      Effect.tap((building) => {
        if (building.state === loggedState) return Effect.void;
        loggedState = building.state;
        return log(`${building.state}\n`);
      }),
      Effect.tap((building) => logBuildOutput(building.id, isBuildOver(building.state))),
      Effect.repeat({
        schedule: Schedule.spaced(BUILD_POLL),
        // oxlint-disable-next-line sbx/no-provider-state-polling -- a snapshot's build, not a VM
        until: (building) => isBuildOver(building.state),
      }),
    );
    if (snapshot.state === "active") {
      return ImageBuild.cases.Built.make({ reference: snapshotName });
    }
    yield* DaytonaSnapshots.removeSnapshot({ id: snapshot.id });
    return ImageBuild.cases.BuildFailed.make({
      message: snapshot.errorReason ?? "Daytona's build failed.",
    });
  });

  /**
   * A build on a snapshot sbx built: a sandbox from it, labelled with the build, runs the steps and
   * is saved as a snapshot, then deleted. A retry finds a snapshot it began saving and waits for it.
   */
  const buildInSandbox = Effect.fnUntraced(
    function* (input: {
      readonly buildId: string;
      readonly snapshotName: string;
      readonly reference: string;
      readonly steps: ReadonlyArray<ImageStep>;
      readonly log: (text: string) => Effect.Effect<void>;
    }) {
      const saving = yield* DaytonaSnapshots.getSnapshot({ id: input.snapshotName }).pipe(
        Effect.asSome,
        Effect.catchTag(["SnapshotNotFound", "NotFound"], () => Effect.succeedNone),
      );
      if (Option.isSome(saving)) return yield* snapshotOutcome(input.snapshotName, input.log);
      yield* deleteBuildSandboxes(input.buildId);
      const buildSandbox = yield* DaytonaSandbox.createSandbox({
        snapshot: input.reference,
        labels: { [BUILD_LABEL]: input.buildId },
        autoStopInterval: AUTO_STOP_MINUTES,
      });
      yield* input.log(`Daytona sandbox ${buildSandbox.id}\n`);
      yield* untilStarted(buildSandbox.id);
      const stepFailure = yield* replayImageSteps(
        input.steps,
        (command, cwd, onOutput) =>
          runCommand(
            buildSandbox.id,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
            onOutput,
          ),
        input.log,
      );
      if (Option.isSome(stepFailure)) {
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* input.log(`▸ saving snapshot ${input.snapshotName}\n`);
      yield* DaytonaSandbox.createSandboxSnapshot({
        sandboxIdOrName: buildSandbox.id,
        name: input.snapshotName,
      });
      return yield* snapshotOutcome(input.snapshotName, input.log);
    },
    (build, input) =>
      build.pipe(Effect.ensuring(deleteBuildSandboxes(input.buildId).pipe(Effect.ignore))),
  );
  return {
    providerId: Providers.Daytona,

    // A sandbox's previews are private (`public` is off by default): its token opens them.
    portEndpoint: ({ externalId, port }) =>
      DaytonaSandbox.getPortPreviewUrl({ sandboxIdOrName: externalId, port }).pipe(
        Effect.map(({ url, token }) => ({
          origin: Redacted.make(new URL(url).origin),
          headers: {
            [PREVIEW_TOKEN_HEADER]: token,
            [SKIP_PREVIEW_WARNING_HEADER]: Redacted.make("true"),
          },
          cookies: {},
        })),
        asProviderCall("portEndpoint"),
      ),

    isPortClosed: isDaytonaPortClosed,

    reservedPorts: DAYTONA_PORTS,

    create: ({ sandboxId, operationId, image }) =>
      DaytonaSandbox.createSandbox({
        name: operationId,
        snapshot: image,
        labels: { [SANDBOX_LABEL]: sandboxId },
        autoStopInterval: AUTO_STOP_MINUTES,
      }).pipe(
        Effect.catchTag("SandboxAlreadyExists", () => getSandbox(operationId)),
        Effect.map((sandbox) => sandbox.id),
        asProviderCall("create", CREATE_TIMEOUT),
      ),

    state: (externalId) =>
      getSandbox(externalId).pipe(
        Effect.map(stateOf),
        Effect.catchTag("SandboxNotFound", () => Effect.succeedNone),
        asProviderCall("state"),
      ),

    startingDetail: (externalId) =>
      getSandbox(externalId).pipe(
        Effect.map((sandbox) => startingPhaseOf(stateOf(sandbox), sandbox.state ?? "unknown")),
        Effect.catchTag("SandboxNotFound", () => Effect.succeedNone),
        asProviderCall("startingDetail"),
      ),

    // Daytona answers a stop of a stopped sandbox with a bad request ("not in a stoppable state");
    // that counts as done only when the sandbox is then stopping, stopped or archived.
    pause: (externalId) =>
      DaytonaSandbox.stopSandbox({ sandboxIdOrName: externalId }).pipe(
        retryWhileChangingState,
        Effect.asVoid,
        Effect.catchTag("BadRequest", (badRequest) =>
          getSandbox(externalId).pipe(
            Effect.flatMap((sandbox) => {
              if (isIn(ProviderSandboxStates.Pausing)(sandbox)) return Effect.void;
              if (isIn(ProviderSandboxStates.Paused)(sandbox)) return Effect.void;
              return Effect.fail(badRequest);
            }),
          ),
        ),
        asProviderCall("pause"),
      ),

    // Daytona accepts a start of a started sandbox; a stop of its own in progress is waited out.
    resume: ({ externalId }) =>
      DaytonaSandbox.startSandbox({ sandboxIdOrName: externalId }).pipe(
        retryWhileChangingState,
        Effect.as(externalId),
        asProviderCall("resume"),
      ),

    destroy,

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    // Daytona builds a snapshot from a Dockerfile, which can't start from a snapshot sbx built: its
    // builder can't pull one from Daytona's own registry (it answers 401), so a build on one runs in
    // a sandbox (`buildInSandbox`). That snapshot keeps the size of the one it started from, since
    // Daytona takes no size for a sandbox from a snapshot and can't resize; a template's refresh
    // starts from the template, which has its size already. Each build is its own snapshot, since
    // Daytona refuses a name in use; a sandbox starts from it by name, at its size.
    buildImage: Effect.fnUntraced(
      function* ({
        buildId,
        name,
        from,
        steps,
        size,
        log,
      }: Parameters<ProviderClient["buildImage"]>[0]) {
        const snapshotName = `${name}-${buildId}`;
        if (ImageSource.$is("BuiltImage")(from)) {
          return yield* buildInSandbox({
            buildId,
            snapshotName,
            reference: from.reference,
            steps,
            log,
          });
        }
        const snapshotRequest: DaytonaSnapshots.CreateSnapshotRequest = {
          name: snapshotName,
          buildInfo: { dockerfileContent: dockerfileOf(from.image, steps) },
        };
        snapshotRequest.cpu = SANDBOX_SIZES[size].cpu;
        snapshotRequest.memory = SANDBOX_SIZES[size].memoryMegabytes / 1024;
        // Daytona's default is 3 GiB, less than sbx's base image and a checkout need; 10 GiB is the
        // most an organization gets without asking Daytona.
        snapshotRequest.disk = SNAPSHOT_DISK_GIB;
        yield* DaytonaSnapshots.createSnapshot(snapshotRequest).pipe(
          Effect.catchTag("Conflict", () => Effect.void),
        );
        yield* log(`Daytona snapshot ${snapshotName}\n`);
        return yield* snapshotOutcome(snapshotName, log);
      },
      asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
    ),

    discardBuild: ({ buildId, name }) =>
      deleteBuildSandboxes(buildId).pipe(
        Effect.andThen(removeSnapshot(`${name}-${buildId}`)),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) => removeSnapshot(reference).pipe(asProviderCall("deleteImage")),

    webhooks: Option.some({ readEvent: readDaytonaEvent }),

    // Daytona leaves a sandbox in `error` or `build_failed` out of its list unless asked for it.
    labelledSandboxes: DaytonaSandbox.listSandboxes.items({ includeErroredDeleted: true }).pipe(
      Stream.runCollect,
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((sandbox) => {
          const sandboxId = sandbox.labels[SANDBOX_LABEL];
          if (sandboxId === undefined || Option.isNone(stateOf(sandbox))) return [];
          return [{ sandboxId, externalId: sandbox.id }];
        }),
      ),
    ),

    checkKey: DaytonaSandbox.listSandboxes({ limit: 1 }).pipe(
      Effect.asVoid,
      asProviderCall("checkKey"),
    ),

    // Daytona's list can lag a new sandbox by a few seconds; the create key, not this, is what keeps
    // a retried create from leaving a second sandbox.
    destroyLeaks: ({ sandboxId, keep }) =>
      DaytonaSandbox.listSandboxes
        .items({
          labels: JSON.stringify({ [SANDBOX_LABEL]: sandboxId }),
          includeErroredDeleted: true,
        })
        .pipe(
          Stream.filter((sandbox) => sandbox.id !== keep && Option.isSome(stateOf(sandbox))),
          Stream.runCollect,
          asProviderCall("list"),
          Effect.flatMap((leaks) =>
            Effect.forEach(leaks, (leak) => destroy(leak.id), { discard: true }),
          ),
        ),
  };
};
