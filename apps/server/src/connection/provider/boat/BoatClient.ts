import * as Crypto from "node:crypto";

import * as Boat from "@distilled.cloud/boat-dev";
import { type SandboxSize, Providers, SandboxId, WebhookSetups } from "@sbx/contract";
import * as Duration from "effect/Duration";
import * as Context from "effect/Context";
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
import { ProviderError, providerCalls } from "../ProviderError.ts";
import { replayImageSteps } from "../image.ts";
import {
  type DeliveryCheck,
  DeliveryChecks,
  ProviderEventRejected,
  ProviderSandboxObservations,
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type ProviderSandboxState,
  ProviderSandboxStates,
  type ProviderClient,
  isPortClosedBy,
  type PortEndpoint,
  SANDBOX_LABEL,
  type StartingDetail,
  type WebhookDelivery,
} from "../ProviderClient.ts";
import { sameSignature } from "../signatures.ts";

/**
 * Boat's webhook is account-wide and registering one needs an admin key, which sbx doesn't hold:
 * the operator registers it once and pastes the signing secret, which Boat shows only then.
 */
export const BOAT_WEBHOOK_SETUP = WebhookSetups.Manual;

import { cleanupCommand, commandFile, commandScript } from "../shell.ts";

class BoatSnapshotFailed extends Schema.TaggedError<BoatSnapshotFailed>()("BoatSnapshotFailed", {
  message: Schema.String,
}) {}

/** How often a build looks whether its saved snapshot is ready. */
const SNAPSHOT_POLL = Duration.seconds(2);

/** A sandbox that should have started ended in another state. */
class SandboxDidNotStart extends Schema.TaggedError<SandboxDidNotStart>()("SandboxDidNotStart", {
  message: Schema.String,
}) {}

class PortNotHosted extends Schema.TaggedError<PortNotHosted>()("PortNotHosted", {
  message: Schema.String,
}) {}

/** Boat takes a hosted port's token in this cookie as well as in its URL's `_token`. */
const PORT_TOKEN_COOKIE = "_port_auth";

const portEndpointOf = (hostedUrl: string | undefined, port: number) => {
  const notHosted = new PortNotHosted({ message: `Boat hosted port ${port} without its token.` });
  if (hostedUrl === undefined) return Effect.fail(notHosted);
  const parsedUrl = new URL(hostedUrl);
  const portToken = parsedUrl.searchParams.get("_token");
  if (portToken === null) return Effect.fail(notHosted);
  return Effect.succeed<PortEndpoint>({
    origin: Redacted.make(parsedUrl.origin),
    headers: {},
    cookies: { [PORT_TOKEN_COOKIE]: Redacted.make(portToken) },
  });
};

/** Boat's relay answers a port nothing listens on with a 502 that says so. */
const isBoatPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: ["upstream unavailable"] }]);

const LISTENERS_TIMEOUT_SECONDS = 10;

/** A local address in `/proc/net/tcp` or `tcp6` (hex, each 32-bit word little-endian) on loopback. */
const isLoopbackAddress = (hexAddress: string) =>
  (hexAddress.length === 8 && hexAddress.endsWith("7F")) ||
  hexAddress === "00000000000000000000000001000000" ||
  (hexAddress.startsWith("0000000000000000FFFF0000") && hexAddress.endsWith("7F"));

/**
 * Whether something listens on the port, and only on loopback, read from the kernel's socket
 * tables so the VM needs no tool for it. The command holds only the port.
 */
const listensOnLoopbackOnly = (externalId: string, port: number) => {
  const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
  return Boat.executeSandboxCommand({
    sandboxId: externalId,
    command: `cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk '$4 == "0A" && $2 ~ /:${hexPort}$/ { print $2 }'`,
    timeoutSeconds: LISTENERS_TIMEOUT_SECONDS,
  }).pipe(
    Effect.map((commandAnswer) => {
      if ("processId" in commandAnswer) return false;
      const localAddresses = commandAnswer.stdout
        .split("\n")
        .map((line) => line.trim().split(":")[0] ?? "")
        .filter((hexAddress) => hexAddress !== "");
      return localAddresses.length > 0 && localAddresses.every(isLoopbackAddress);
    }),
  );
};

/** Boat's own services in every sandbox: SSH, the desktop and its stream, its agent. */
const BOAT_PORTS = [
  22,
  6080,
  8090,
  8911,
  ...Array.from({ length: 27 }, (_, index) => 47_984 + index),
];

/** How often a build looks whether its build sandbox has started. */
const BUILD_SANDBOX_POLL = Duration.seconds(1);

/** Waits until a new sandbox is running; `error` or `cancelled` end the wait as a failure. */
const untilRunning = (externalId: string) =>
  Boat.getSandbox({ sandboxId: externalId }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(BUILD_SANDBOX_POLL),
      // oxlint-disable-next-line sbx/no-provider-state-polling -- the build's own sandbox, which buildImage runs its steps in
      until: ({ sandbox }) =>
        !Option.contains(providerSandboxStateOf(sandbox), ProviderSandboxStates.Starting),
    }),
    Effect.flatMap(({ sandbox }) => {
      if (Option.contains(providerSandboxStateOf(sandbox), ProviderSandboxStates.Running)) {
        return Effect.void;
      }
      return Effect.fail(
        new SandboxDidNotStart({ message: `The sandbox ended in ${sandbox.state}, not running.` }),
      );
    }),
  );

/**
 * How often `exec` looks whether a detached command has ended: soon at first, since most commands
 * take well under a second, then once a second.
 */
const COMMAND_POLL = Schedule.min([
  Schedule.exponential("100 millis"),
  Schedule.spaced(Duration.seconds(1)),
]);

/**
 * How long a Boat sandbox runs before Boat stops it (`ttlSeconds`, kept across resumes), in
 * seconds: a backstop, since sbx pauses a sandbox once its own TTL has passed unused.
 */
const LIFETIME_SECONDS = 24 * 60 * 60;

/** How soon a create retries while Boat is still making the sandbox for the same key. */
const CREATE_RETRY = Duration.seconds(1);

/** Boat's answer to a create retried while the first create with that key is still running. */
const isStillCreating = (error: { readonly _tag: string; readonly message: string }) =>
  // oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list Conflict, so neither catchTag nor a guard can name it
  error._tag === "Conflict" && error.message.includes("still being created");

/** Boat's machine types are our sizes, its medium named `default`. */
const BOAT_TYPES: { readonly [Size in SandboxSize]: Boat.CreateSandboxRequestType } = {
  small: "small",
  medium: "default",
  large: "large",
};

/** Boat's states, in our words. `cancelled` means the sandbox never got a machine: it is gone. */
const BOAT_STATES: {
  readonly [BoatState in Boat.SandboxState]: Option.Option<ProviderSandboxState>;
} = {
  init: Option.some(ProviderSandboxStates.Starting),
  provisioning: Option.some(ProviderSandboxStates.Starting),
  provisioned: Option.some(ProviderSandboxStates.Starting),
  cloning: Option.some(ProviderSandboxStates.Starting),
  ready: Option.some(ProviderSandboxStates.Running),
  idle: Option.some(ProviderSandboxStates.Running),
  running: Option.some(ProviderSandboxStates.Running),
  archiving: Option.some(ProviderSandboxStates.Pausing),
  archived: Option.some(ProviderSandboxStates.Paused),
  error: Option.some(ProviderSandboxStates.Failed),
  cancelled: Option.none(),
};

/**
 * A sandbox restored from a snapshot (every one sbx starts, and every resume) is `ready` before its
 * files have all come in: until then `/home/user` is a mount that serves them, which Boat swaps for
 * the real disk at the end. A process started before the swap keeps its working directory, files
 * and sockets on the mount that went away (process-compose's socket stops answering), and replacing
 * folders during the copy fails at random, so the sandbox counts as starting until it is
 * `hydrated`, measured at 7 to 10 seconds after `ready` for a template with a toolchain.
 */
const providerSandboxStateOf = (sandbox: Boat.Sandbox) => {
  const providerSandboxState = BOAT_STATES[sandbox.state];
  if (
    sandbox.hydrated === false &&
    Option.contains(providerSandboxState, ProviderSandboxStates.Running)
  ) {
    return Option.some(ProviderSandboxStates.Starting);
  }
  return providerSandboxState;
};

/**
 * Where a starting sandbox is: Boat's state until it is `ready`, then the restore's phase, which
 * says `degraded` or `stuck` while Boat retries a step that failed. Boat leaves the restore out
 * when the machine doesn't answer it in time.
 */
const startingDetailOf = (sandbox: Boat.Sandbox): Option.Option<StartingDetail> => {
  if (!Option.contains(providerSandboxStateOf(sandbox), ProviderSandboxStates.Starting)) {
    return Option.none();
  }
  if (sandbox.hydration === undefined || sandbox.hydration === null) {
    return Option.some({ phase: sandbox.state, copiedPercent: null });
  }
  const { phase, percent, entriesDone, entriesTotal } = sandbox.hydration;
  const copied = { phase, copiedFiles: entriesDone, totalFiles: entriesTotal };
  if (percent === null) return Option.some({ ...copied, copiedPercent: null });
  return Option.some({
    ...copied,
    copiedPercent: Math.min(100, Math.max(0, Math.floor(percent))),
  });
};

/**
 * The events sbx subscribes to. Each carries the state Boat moved the sandbox to, except
 * `sandbox.hydrated`, which comes after `ready` once its files are all on its disk.
 */
const BoatEventType = Schema.Literals([
  "sandbox.ready",
  "sandbox.hydrated",
  "sandbox.error",
  "sandbox.archived",
]);

/**
 * Boat's payload names the sandbox but carries no labels, so a sandbox is also named after its
 * label (`sbx: <sandbox id>`), and an event reads it from the name.
 */
const SANDBOX_NAME_PREFIX = `${SANDBOX_LABEL}: `;
const sandboxNameOf = (sandboxId: SandboxId) => `${SANDBOX_NAME_PREFIX}${sandboxId}`;

const BoatWebhookPayload = Schema.Struct({
  id: Schema.String,
  type: BoatEventType,
  data: Schema.Struct({
    sandbox: Schema.Struct({ id: Schema.String, name: Schema.NullishOr(Schema.String) }),
    state: Schema.optional(Schema.Literals(Record.keys(BOAT_STATES))),
  }),
});
const decodeBoatWebhookPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(BoatWebhookPayload),
);
const decodeSandboxId = Schema.decodeUnknownOption(SandboxId);

/** Boat signs each attempt's timestamp; an attempt older than this is refused, as Boat advises. */
const SIGNATURE_TOLERANCE = Duration.minutes(5);

/** Boat's signature: `v1=` and a hex HMAC-SHA256 over `<delivery id>.<timestamp>.<raw body>`. */
const boatSignatureOf = (
  signingSecret: Redacted.Redacted,
  deliveryId: string,
  timestamp: string,
  body: string,
) =>
  Crypto.createHmac("sha256", Redacted.value(signingSecret))
    .update(`${deliveryId}.${timestamp}.${body}`)
    .digest("hex");

const rejected = (failedDeliveryCheck: DeliveryCheck, message: string) =>
  new ProviderEventRejected({ providerId: Providers.Boat, failedDeliveryCheck, message });

const readBoatEvent = Effect.fnUntraced(function* (webhookDelivery: WebhookDelivery) {
  const header = (name: string) =>
    Option.getOrElse(Headers.get(webhookDelivery.headers, name), () => "");
  const deliveryId = header("x-ascii-delivery");
  const timestamp = header("x-ascii-timestamp");
  const signature = header("x-ascii-signature").replace(/^v1=/u, "").toLowerCase();
  const signedAt = Number(timestamp) * 1000;
  if (
    timestamp === "" ||
    !Number.isFinite(signedAt) ||
    Math.abs(webhookDelivery.receivedAt - signedAt) > Duration.toMillis(SIGNATURE_TOLERANCE)
  ) {
    return yield* rejected(
      DeliveryChecks.Timestamp,
      "The delivery's x-ascii-timestamp is missing or too old.",
    );
  }
  if (
    !sameSignature(
      signature,
      boatSignatureOf(webhookDelivery.signingSecret, deliveryId, timestamp, webhookDelivery.body),
    )
  ) {
    return yield* rejected(
      DeliveryChecks.Signature,
      "The x-ascii-signature doesn't match the webhook's signing secret.",
    );
  }
  const payload = decodeBoatWebhookPayload(webhookDelivery.body);
  if (Option.isNone(payload)) return Option.none();
  const { sandbox, state } = payload.value.data;
  let providerSandboxState: Option.Option<ProviderSandboxState>;
  if (payload.value.type === "sandbox.hydrated") {
    providerSandboxState = Option.some(ProviderSandboxStates.Running);
  } else if (state === undefined) {
    return Option.none();
  } else {
    providerSandboxState = BOAT_STATES[state];
  }
  // A VM made before sbx named it after its sandbox has no name to read: sbx finds its sandbox by
  // the VM's id instead.
  const name = sandbox.name ?? "";
  let sandboxId: SandboxId | null = null;
  if (name.startsWith(SANDBOX_NAME_PREFIX)) {
    sandboxId = Option.getOrNull(decodeSandboxId(name.slice(SANDBOX_NAME_PREFIX.length)));
  }
  return Option.some({
    eventId: payload.value.id,
    sandboxId,
    externalId: sandbox.id,
    // `cancelled`: the sandbox never got a machine, so there is none.
    state: Option.getOrElse(providerSandboxState, () => ProviderSandboxObservations.Gone),
  });
});

/** Every Boat sandbox with the label, destroyed. */
const destroyLabelled = (label: string) =>
  Boat.listSandboxes.items({ label: [label] }).pipe(
    Stream.runCollect,
    Effect.flatMap((labelled) =>
      Effect.forEach(
        labelled,
        (labelledSandbox) =>
          Boat.deleteSandbox({
            sandboxId: labelledSandbox.id,
            xAsciiConfirmDelete: labelledSandbox.id,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void)),
        { discard: true },
      ),
    ),
  );

const snapshotNameOf = (name: string, buildId: string) => `${name}-${buildId}`;

/** Deletes a saved snapshot; one that is gone succeeds. */
const deleteSnapshot = (snapshotName: string) =>
  Boat.deleteSavedSnapshot({ name: snapshotName }).pipe(
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );

/**
 * How much later Boat's deadline for a waited command falls than the caller's, and the call's than
 * Boat's, so a command that ends just past the caller's deadline still returns its exit code. Boat,
 * not the VM's `timeout` (30 s later), then stops one that runs on, with every process it started.
 */
const DEADLINE_MARGIN = Duration.seconds(5);

/**
 * The longest command waited for in one request, rather than detached, its margin included. Boat
 * would wait 10 minutes, but nobody has seen a request from the Worker stay open that long, and the
 * commands one request speeds up have deadlines of 2 minutes or less.
 */
const LONGEST_WAITED_COMMAND = Duration.subtract(Duration.minutes(5), DEADLINE_MARGIN);

/** How long Boat holds a command sent while the sandbox is still starting, before running it. */
const BOAT_START_WAIT = Duration.minutes(1);

const isWaited = (timeout: Duration.Duration) =>
  Duration.isLessThanOrEqualTo(timeout, LONGEST_WAITED_COMMAND);

const waitOrDetach = (timeout: Duration.Duration) => {
  if (isWaited(timeout)) {
    return {
      timeoutSeconds: Math.ceil(Duration.toSeconds(Duration.sum(timeout, DEADLINE_MARGIN))),
    };
  }
  return { detached: true };
};

/**
 * `exec`'s deadline. A waited command can't be stopped once sent, so the call outlasts Boat's wait
 * for a starting sandbox too: a call cut short would leave it running beside the step's retry. A
 * detached command is stopped when the call ends.
 */
const execDeadlineOf = (timeout: Duration.Duration) => {
  const afterBoat = Duration.sum(timeout, Duration.times(DEADLINE_MARGIN, 2));
  if (isWaited(timeout)) return Duration.sum(afterBoat, BOAT_START_WAIT);
  return afterBoat;
};

/**
 * Runs a script with `bash -lc` and waits for it. Boat keeps a command's arguments, so the script is
 * uploaded to a file the command deletes as it opens it (`commandFile`). A command of up to 5
 * minutes is answered when it ends, one call fewer than polling; a longer one starts detached and is
 * polled until it ends, and the caller's deadline ends a wait that is too long, and stops it.
 */
const runCommand = Effect.fnUntraced(function* (
  externalId: string,
  script: string,
  timeout: Duration.Duration,
  onOutput?: (outputTail: string) => void,
) {
  const { path, command } = commandFile(script, timeout);
  yield* Boat.writeSandboxFile({ sandboxId: externalId, path, content: script }).pipe(
    Effect.onError(() => cleanupCommand(Boat.deleteFile({ sandboxId: externalId, path }))),
  );
  const commandStart = yield* Boat.executeSandboxCommand({
    sandboxId: externalId,
    command,
    ...waitOrDetach(timeout),
  }).pipe(
    // A request that failed may have started the command, which deleted its script: sent again, it
    // would run once more and fail on the missing file. A throttled one never started it.
    Boat.Retry.throttling,
    Effect.onError(() => cleanupCommand(Boat.deleteFile({ sandboxId: externalId, path }))),
  );
  if (!("processId" in commandStart)) {
    // Boat stopped it past its deadline: a timeout, as when the call's own deadline ends a wait.
    if (commandStart.timedOut) {
      return yield* new ProviderError({
        providerId: Providers.Boat,
        operation: "exec",
        failure: "timeout",
        retryable: true,
        message: `${Providers.Boat} didn't answer exec within ${Duration.format(timeout)}.`,
      });
    }
    return {
      exitCode: commandStart.exitCode ?? -1,
      outputTail: outputTailOf(commandStart.stdout + commandStart.stderr),
    };
  }
  const commandStatus = yield* Boat.getCommandStatus({
    sandboxId: externalId,
    processId: commandStart.processId,
    // Bytes, not characters: a UTF-8 character takes up to four.
    tailBytes: OUTPUT_TAIL_CHARACTERS * 4,
  }).pipe(
    Effect.tap(({ stdout, stderr }) =>
      Effect.sync(() => onOutput?.(outputTailOf(stdout + stderr))),
    ),
    Effect.repeat({
      schedule: COMMAND_POLL,
      // oxlint-disable-next-line sbx/no-provider-state-polling -- a command's status, not the VM's state
      until: (polledStatus) => !polledStatus.running,
    }),
    Effect.onInterrupt(() =>
      cleanupCommand(
        Boat.stopCommand({ sandboxId: externalId, processId: commandStart.processId }),
      ),
    ),
  );
  return {
    exitCode: commandStatus.exitCode ?? -1,
    outputTail: outputTailOf(commandStatus.stdout + commandStatus.stderr),
  };
});

/**
 * Boat as a provider, through distilled's Boat client. Boat pauses by stopping: the stop
 * archives the disk (`archiving`, then `archived`) and a resume brings it back. A resume sent
 * while Boat is still archiving never answers, so the pause operation waits until the sandbox is
 * archived (for its `sandbox.archived` event, or by reading it), and a resume first waits out an
 * archive in progress (a TTL stop).
 */
export const BoatClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const credentials = Effect.succeed({
    apiKey: configuration.apiKey,
    apiBaseUrl: configuration.apiUrl ?? Boat.DEFAULT_API_BASE_URL,
  });
  const asProviderCall = providerCalls(
    Providers.Boat,
    Context.make(Boat.Credentials, credentials).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  const destroy = (externalId: string) =>
    // Boat asks for the id twice, as a guard against deleting the wrong sandbox.
    Boat.deleteSandbox({
      sandboxId: externalId,
      xAsciiConfirmDelete: externalId,
    }).pipe(
      Effect.asVoid,
      Effect.catchTag("NotFound", () => Effect.void),
      asProviderCall("destroy"),
    );

  return {
    providerId: Providers.Boat,

    webhooks: Option.some({ readEvent: readBoatEvent }),

    // Boat's idempotency key makes a retried create return the same sandbox, for 24 hours. A
    // retry that arrives while the first create is still running is told to try again shortly.
    create: ({ sandboxId, operationId, image, size }) =>
      Boat.createSandbox({
        idempotencyKey: operationId,
        type: BOAT_TYPES[size],
        from: image,
        labels: { [SANDBOX_LABEL]: sandboxId },
        name: sandboxNameOf(sandboxId),
        ttlSeconds: LIFETIME_SECONDS,
      }).pipe(
        Effect.retry({ schedule: Schedule.spaced(CREATE_RETRY), while: isStillCreating }),
        Effect.map(({ sandbox }) => sandbox.id),
        asProviderCall("create", CREATE_TIMEOUT),
      ),

    state: (externalId) =>
      Boat.getSandbox({ sandboxId: externalId }).pipe(
        Effect.map(({ sandbox }) => providerSandboxStateOf(sandbox)),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asProviderCall("state"),
      ),

    startingDetail: (externalId) =>
      Boat.getSandbox({ sandboxId: externalId }).pipe(
        Effect.map(({ sandbox }) => startingDetailOf(sandbox)),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asProviderCall("startingDetail"),
      ),

    // Boat accepts a stop while archiving or archived; SandboxAlreadyStopped covers older answers.
    // The stop returns at once; the operation then waits until the sandbox is archived, through
    // Boat's `sandbox.archived` event with a webhook, or by reading it again without one.
    pause: (externalId) =>
      Boat.stopSandbox({ sandboxId: externalId }).pipe(
        Effect.asVoid,
        Effect.catchTag("SandboxAlreadyStopped", () => Effect.void),
        asProviderCall("pause"),
      ),
    // Boat accepts a resume mid-archive and of a running sandbox.
    resume: ({ externalId }) =>
      Boat.resumeSandbox({ sandboxId: externalId }).pipe(
        Effect.as(externalId),
        asProviderCall("resume"),
      ),

    destroy,

    // Hosting a port again answers the same URL and token, and sets the relay again: Boat reaches
    // a loopback-only server only through its relay, which it refuses for one on every address.
    portEndpoint: ({ externalId, port }) =>
      listensOnLoopbackOnly(externalId, port).pipe(
        Effect.flatMap((localhost) => Boat.hostPort({ sandboxId: externalId, port, localhost })),
        Effect.flatMap(({ url }) => portEndpointOf(url, port)),
        asProviderCall("portEndpoint"),
      ),

    isPortClosed: isBoatPortClosed,

    reservedPorts: BOAT_PORTS,

    checkKey: Boat.listSandboxes({ limit: 1 }).pipe(Effect.asVoid, asProviderCall("checkKey")),

    labelledSandboxes: Boat.listSandboxes.items({}).pipe(
      Stream.runCollect,
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((sandbox) => {
          const sandboxId = sandbox.labels?.[SANDBOX_LABEL];
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: sandbox.id }];
        }),
      ),
    ),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runCommand(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", execDeadlineOf(timeout)),
      ),

    // Boat can't build images: the steps run in a sandbox labelled with the build, which is saved
    // as a saved snapshot named after the build and then destroyed. A name of its own means no
    // other build can save over it, or delete it as a previous image.
    buildImage: Effect.fnUntraced(
      function* ({ buildId, name, from, steps, log }: Parameters<ProviderClient["buildImage"]>[0]) {
        const snapshotName = snapshotNameOf(name, buildId);
        // A build that was cut off (a crash, a deadline) may have left its sandbox behind.
        yield* destroyLabelled(`${BUILD_LABEL}=${buildId}`);
        // Boat starts only from its own Ubuntu 24.04 (sbx's public image, `BASE_IMAGE.from`) or
        // from a saved snapshot.
        const { sandbox } = yield* Boat.createSandbox({
          labels: { [BUILD_LABEL]: buildId },
          ttlSeconds: BUILD_TIMEOUT_MINUTES * 60,
          ...ImageSource.$match(from, {
            PublicImage: () => ({}),
            BuiltImage: ({ reference }) => ({ from: reference }),
          }),
        });
        yield* log(`Boat sandbox ${sandbox.id}\n`);
        yield* untilRunning(sandbox.id);
        const stepFailure = yield* replayImageSteps(
          steps,
          (command, cwd, onOutput) =>
            runCommand(
              sandbox.id,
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
        yield* Boat.saveSavedSnapshot({ sandboxId: sandbox.id, name: snapshotName });
        const { snapshot } = yield* Boat.getSavedSnapshot({ name: snapshotName }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(SNAPSHOT_POLL),
            // oxlint-disable-next-line sbx/no-provider-state-polling -- a snapshot buildImage saves, not a VM
            until: ({ snapshot: savedSnapshot }) => savedSnapshot.status !== "saving",
          }),
        );
        // Every step worked, so a snapshot that can't be saved is Boat's failure, not the build's.
        if (snapshot.status === "failed") {
          return yield* new BoatSnapshotFailed({
            message: `Saving the snapshot failed: ${snapshot.error ?? "Boat gave no reason"}.`,
          });
        }
        return ImageBuild.cases.Built.make({ reference: snapshotName });
      },
      (build, { buildId }) =>
        build.pipe(
          Effect.ensuring(destroyLabelled(`${BUILD_LABEL}=${buildId}`).pipe(Effect.ignore)),
        ),
      asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
    ),

    // The build's sandbox, and its snapshot when saving it began but the build didn't finish.
    discardBuild: ({ buildId, name }) =>
      destroyLabelled(`${BUILD_LABEL}=${buildId}`).pipe(
        Effect.andThen(deleteSnapshot(snapshotNameOf(name, buildId))),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) => deleteSnapshot(reference).pipe(asProviderCall("deleteImage")),

    destroyLeaks: ({ sandboxId, keep }) =>
      Boat.listSandboxes.items({ label: [`${SANDBOX_LABEL}=${sandboxId}`] }).pipe(
        Stream.filter((sandbox) => sandbox.id !== keep),
        Stream.runCollect,
        asProviderCall("list"),
        Effect.flatMap((leaks) =>
          Effect.forEach(leaks, (leak) => destroy(leak.id), { discard: true }),
        ),
      ),
  };
};
