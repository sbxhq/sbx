import * as Modal from "@distilled.cloud/modal";
import * as ModalApp from "@distilled.cloud/modal/app";
import * as ModalContainer from "@distilled.cloud/modal/container";
import * as ModalImage from "@distilled.cloud/modal/image";
import * as ModalSandbox from "@distilled.cloud/modal/sandbox";
import {
  SANDBOX_SIZES,
  type SandboxSize,
  KEY_PART_SEPARATOR,
  type OperationId,
  Providers,
  SANDBOX_HOME,
  type SandboxId,
  WebhookSetups,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import { providerCalls } from "../ProviderError.ts";
import { dockerfileOf } from "../image.ts";
import {
  BUILD_TIMEOUT_MINUTES,
  type CommandResult,
  ImageBuild,
  ImageSource,
  outputTailOf,
  type ProviderSandboxState,
  ProviderSandboxStates,
  type ProviderClient,
  isPortClosedBy,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { commandArguments, commandScript } from "../shell.ts";

/** The Modal App every sbx sandbox runs in, made in the workspace on the first create. */
const APP_NAME = "sbx";

const IMAGE_BUILDER_VERSION = "2025.06";

/** The tag an image sbx built goes by in the Dockerfile of an image built on top of it. */
const BASE_IMAGE_TAG = "base";

/** What a sandbox runs: nothing, until there is an application to run. */
const ENTRYPOINT = ["sleep", "infinity"];

/** How long a Modal sandbox runs before Modal ends it, in seconds: Modal's longest, a day. */
const LIFETIME_SECONDS = 24 * 60 * 60;

/** How long one wait call asks Modal to hold, in seconds; under each call's own deadline. */
const WAIT_SECONDS = 50;

const CONNECT_TOKEN_COOKIE = "_modal_connect_token";

const isModalPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: [] }]);

/** The tag a paused sandbox carries: the memory snapshot it can be restored from. */
const SNAPSHOT_TAG = "sbx-snapshot";

/** Modal's status for a task (an image build, a snapshot) that finished well. */
const SUCCESS: ModalImage.GenericResultGenericStatus = "GENERIC_STATUS_SUCCESS";

const PIPE: ModalContainer.ExecOutputOption = "EXEC_OUTPUT_OPTION_PIPE";
const DEVNULL: ModalContainer.ExecOutputOption = "EXEC_OUTPUT_OPTION_DEVNULL";
const STDOUT: ModalContainer.FileDescriptor = "FILE_DESCRIPTOR_STDOUT";

/** A task's result is final once its status is set; Modal can answer one before that. */
const isFinished = <TaskResult extends { readonly status: string }>(
  taskResult: TaskResult | undefined,
): taskResult is TaskResult =>
  taskResult !== undefined && taskResult.status !== "GENERIC_STATUS_UNSPECIFIED";

class ModalTaskFailed extends Schema.TaggedError<ModalTaskFailed>()("ModalTaskFailed", {
  message: Schema.String,
}) {}

/** A sandbox that ended without a snapshot to restore it from: it can't be resumed. */
class NothingToRestore extends Schema.TaggedError<NothingToRestore>()("NothingToRestore", {
  message: Schema.String,
}) {}

/**
 * Modal answers a sandbox or snapshot it doesn't know with `NotFound` and a name in use with
 * `Conflict`, but distilled's generated error types for these operations don't list them (an
 * upstream gap), so `catchTag` can't name them; they are matched by tag.
 */
// oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list NotFound, so neither catchTag nor a guard can name it
const isNotFound = (error: { readonly _tag: string }) => error._tag === "NotFound";
// oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list Conflict, so neither catchTag nor a guard can name it
const isNameInUse = (error: { readonly _tag: string }) => error._tag === "Conflict";

type Tags = ReadonlyArray<{
  readonly tagName?: string | undefined;
  readonly tagValue?: string | undefined;
}>;

const tagValue = (tags: Tags, tagName: string) =>
  Option.fromUndefinedOr(tags.find((tag) => tag.tagName === tagName)?.tagValue);

const sandboxApp = ModalApp.appGetOrCreate({
  appName: APP_NAME,
  objectCreationType: "OBJECT_CREATION_TYPE_CREATE_IF_MISSING",
});

/**
 * An image from Dockerfile commands, built by Modal the first time it sees them and answered at
 * once after that, as long as the commands stay the same.
 */
const joinedImage = Effect.fnUntraced(function* (
  appId: string,
  image: ModalImage.Image,
  log: (text: string) => Effect.Effect<void>,
) {
  const created = yield* ModalImage.imageGetOrCreate({
    appId,
    image,
    builderVersion: IMAGE_BUILDER_VERSION,
  });
  let buildResult = created.result;
  // Each join picks up after the last log line the one before passed on.
  let lastEntryId: string | undefined;
  while (!isFinished(buildResult)) {
    const joinRequest: ModalImage.ImageJoinStreamingRequest = {
      imageId: created.imageId,
      timeout: WAIT_SECONDS,
    };
    if (lastEntryId !== undefined) joinRequest.lastEntryId = lastEntryId;
    const joined = yield* ModalImage.imageJoinStreaming.stream(joinRequest).pipe(
      Stream.tap((message) => {
        if (message.entryId !== "") lastEntryId = message.entryId;
        const output = message.taskLogs.map((taskLog) => taskLog.data).join("");
        if (output === "") return Effect.void;
        return log(output);
      }),
      Stream.filter((message) => isFinished(message.result)),
      Stream.runHead,
    );
    buildResult = Option.getOrUndefined(joined)?.result;
  }
  return { imageId: created.imageId, buildResult };
});

/** `NotFound` when Modal doesn't know the sandbox. */
const hasEnded = (externalId: string) =>
  ModalSandbox.waitSandbox({ sandboxId: externalId, timeout: 0 }).pipe(
    Effect.map((answer) => isFinished(answer.result)),
  );

const tagsOf = (externalId: string) =>
  ModalSandbox.getSandboxTag({ sandboxId: externalId }).pipe(Effect.map(({ tags }) => tags));

/**
 * The name of the Modal sandbox an operation starts: the sandbox's id, then the operation id
 * without its prefix (both in full are longer than Modal allows). Modal refuses a second running
 * sandbox with a name in use, so a retried create or resume finds the one it started, while a later
 * operation never takes over an earlier one's VM, which may be parked as a dead letter for a person
 * to destroy.
 */
const startedSandboxName = (sandboxId: string, operationId: OperationId) =>
  `${sandboxId}-${operationId.slice(operationId.lastIndexOf("_") + 1)}`;

/** A Modal sandbox an operation of the sandbox started: labelled, or named after the sandbox. */
const isStartedFor =
  (sandboxId: SandboxId) => (sandbox: { readonly name: string; readonly tags: Tags }) =>
    Option.contains(tagValue(sandbox.tags, SANDBOX_LABEL), sandboxId) ||
    sandbox.name.startsWith(`${sandboxId}-`);

/** A running sandbox with the name: the one a create or restore already started. */
const runningByName = (sandboxName: string) =>
  ModalSandbox.sandboxGetFromName({ appName: APP_NAME, sandboxName }).pipe(
    Effect.map(({ sandboxId }) => sandboxId),
  );

/** Every sandbox matching the request: Modal answers in batches, newest first. */
const listedSandboxes = (request: Omit<ModalSandbox.ListSandboxRequest, "beforeTimestamp">) =>
  Stream.paginate(undefined, (beforeTimestamp: number | undefined) =>
    ModalSandbox.listSandbox({ ...request, beforeTimestamp }).pipe(
      Effect.map(
        ({ sandboxes }) =>
          [
            sandboxes,
            Option.map(Option.fromUndefinedOr(sandboxes.at(-1)), (oldest) => oldest.createdAt),
          ] as const,
      ),
    ),
  ).pipe(Stream.runCollect);

/** A snapshot's state: `pausing` while Modal still takes it, `paused` once it can be restored. */
const snapshotState = (snapshotId: string) =>
  ModalSandbox.waitSandboxSnapshot({ snapshotId, timeout: 0 }).pipe(
    Effect.map((answer): Option.Option<ProviderSandboxState> => {
      if (!isFinished(answer.result)) return Option.some(ProviderSandboxStates.Pausing);
      if (answer.result.status === SUCCESS) return Option.some(ProviderSandboxStates.Paused);
      return Option.some(ProviderSandboxStates.Failed);
    }),
    Effect.catchIf(isNotFound, () => Effect.succeedNone),
  );

/**
 * Runs a script with `bash -lc` in the sandbox's container and waits for it to end. The script goes
 * in on stdin; Modal's stderr option doesn't fold stderr into stdout, so the script does
 * (`exec 2>&1`). The output is read in holds of `WAIT_SECONDS`, from the last batch read, until a
 * batch carries the exit code.
 */
const runScript = Effect.fnUntraced(function* (
  externalId: string,
  script: string,
  timeout: Duration.Duration,
) {
  const { taskId } = yield* ModalSandbox.sandboxGetTaskId({
    sandboxId: externalId,
    timeout: WAIT_SECONDS,
    waitUntilReady: true,
  });
  if (taskId === undefined) {
    return yield* new ModalTaskFailed({ message: "The sandbox has ended." });
  }
  const { execId } = yield* ModalContainer.execContainer({
    taskId,
    // Modal runs commands as root and its containers block `sudo` for anyone else ("no new
    // privileges"), so commands stay root, at the sandbox user's home like on every provider.
    command: ["env", `HOME=${SANDBOX_HOME}`, ...commandArguments(script, timeout)],
    stdoutOutput: PIPE,
    stderrOutput: DEVNULL,
    timeoutSecs: Math.ceil(Duration.toSeconds(timeout)),
  });
  yield* ModalContainer.containerExecPutInput({
    execId,
    input: { messageIndex: "1", message: Buffer.from(script).toString("base64"), eof: true },
  });
  let outputTail = "";
  let lastBatchIndex: string | undefined = undefined;
  let exitCode: number | undefined = undefined;
  while (exitCode === undefined) {
    const batches: ReadonlyArray<ModalContainer.RuntimeOutputBatch> =
      yield* ModalContainer.containerExecGetOutput
        .stream({ execId, timeout: WAIT_SECONDS, fileDescriptor: STDOUT, lastBatchIndex })
        .pipe(
          Stream.takeUntil((batch) => batch.exitCode !== undefined),
          Stream.runCollect,
        );
    for (const batch of batches) {
      outputTail = outputTailOf(
        outputTail + batch.items.map((outputLine) => outputLine.message).join(""),
      );
      lastBatchIndex = batch.batchIndex;
      exitCode = batch.exitCode;
    }
  }
  const commandResult: CommandResult = { exitCode, outputTail };
  return commandResult;
});

/** Modal sends no events about sandboxes; sbx reads them. */
export const MODAL_WEBHOOK_SETUP = WebhookSetups.Unsupported;

/**
 * Modal's gRPC API over `fetch`, which Modal's proxy bridges. A pause takes a memory snapshot, which
 * ends the sandbox, and tags it (`sbx-snapshot`); a resume restores it into a new sandbox. Each
 * create and resume names its sandbox after the sandbox and the operation (`startedSandboxName`).
 */
export const ModalClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  // The key is the token id and the token secret, joined by `KEY_PART_SEPARATOR`; one that isn't
  // is refused by Modal like a wrong one.
  const [tokenId = "", tokenSecret = ""] = Redacted.value(configuration.apiKey).split(
    KEY_PART_SEPARATOR,
  );
  const credentials = Effect.succeed({
    tokenId: Redacted.make(tokenId),
    tokenSecret: Redacted.make(tokenSecret),
    apiBaseUrl: configuration.apiUrl ?? Modal.DEFAULT_API_BASE_URL,
  });
  const asProviderCall = providerCalls(
    Providers.Modal,
    Context.make(Modal.Credentials, credentials).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  const destroy = (externalId: string) =>
    ModalSandbox.terminateSandbox({ sandboxId: externalId }).pipe(
      Effect.asVoid,
      Effect.catchIf(isNotFound, () => Effect.void),
      asProviderCall("destroy"),
    );

  const create = Effect.fnUntraced(
    function* ({
      sandboxId,
      operationId,
      image,
      size,
    }: {
      readonly sandboxId: SandboxId;
      readonly operationId: OperationId;
      readonly image: string;
      readonly size: SandboxSize;
    }) {
      const { appId } = yield* sandboxApp;
      const created = yield* ModalSandbox.createSandbox({
        appId,
        definition: {
          name: startedSandboxName(sandboxId, operationId),
          imageId: image,
          entrypointArgs: ENTRYPOINT,
          timeoutSecs: LIFETIME_SECONDS,
          enableSnapshot: true,
          resources: {
            milliCpu: SANDBOX_SIZES[size].cpu * 1000,
            memoryMb: SANDBOX_SIZES[size].memoryMegabytes,
          },
        },
        tags: [{ tagName: SANDBOX_LABEL, tagValue: sandboxId }],
      });
      return created.sandboxId;
    },
    (created, { sandboxId, operationId }) =>
      // Modal refuses a second running sandbox with the name: a retried create finds the first.
      created.pipe(
        Effect.catchIf(isNameInUse, () =>
          runningByName(startedSandboxName(sandboxId, operationId)),
        ),
      ),
    asProviderCall("create", CREATE_TIMEOUT),
  );

  // A tagged sandbox is `pausing` until Modal has taken its snapshot and ended it, then `paused`
  // (`failed` when the snapshot failed). An untagged one is `running`, or gone once it has ended.
  const state = Effect.fnUntraced(
    function* (externalId: string) {
      const ended = yield* hasEnded(externalId);
      const snapshotId = tagValue(yield* tagsOf(externalId), SNAPSHOT_TAG);
      if (Option.isNone(snapshotId)) {
        if (ended) return Option.none<ProviderSandboxState>();
        return Option.some(ProviderSandboxStates.Running);
      }
      const snapshot = yield* snapshotState(snapshotId.value);
      if (!ended && Option.contains(snapshot, ProviderSandboxStates.Paused)) {
        return Option.some(ProviderSandboxStates.Pausing);
      }
      return snapshot;
    },
    Effect.catchIf(isNotFound, () => Effect.succeedNone),
    asProviderCall("state"),
  );

  // Modal ends the sandbox itself once the snapshot is taken. The snapshot id is tagged as soon as
  // Modal hands it out, so a pause run again finds it instead of losing it with the ended sandbox.
  const pause = Effect.fnUntraced(function* (externalId: string) {
    const tags = yield* tagsOf(externalId);
    const taggedSnapshotId = tagValue(tags, SNAPSHOT_TAG);
    if (Option.isSome(taggedSnapshotId)) {
      const snapshot = yield* snapshotState(taggedSnapshotId.value);
      if (
        Option.exists(snapshot, (snapshotStatus) => snapshotStatus !== ProviderSandboxStates.Failed)
      )
        return;
    }
    if (yield* hasEnded(externalId)) {
      return yield* new NothingToRestore({ message: "The sandbox ended without a snapshot." });
    }
    const { snapshotId } = yield* ModalSandbox.sandboxSnapshot({ sandboxId: externalId });
    yield* ModalSandbox.setSandboxTag({
      sandboxId: externalId,
      tags: tags
        .filter((tag) => tag.tagName !== SNAPSHOT_TAG)
        .concat([{ tagName: SNAPSHOT_TAG, tagValue: snapshotId }]),
    });
  }, asProviderCall("pause"));

  const resume = Effect.fnUntraced(
    function* ({
      externalId,
      operationId,
    }: {
      readonly externalId: string;
      readonly operationId: OperationId;
    }) {
      if (!(yield* hasEnded(externalId))) return externalId;
      const tags = yield* tagsOf(externalId);
      const snapshotId = tagValue(tags, SNAPSHOT_TAG);
      const sandboxId = tagValue(tags, SANDBOX_LABEL);
      if (Option.isNone(snapshotId) || Option.isNone(sandboxId)) {
        return yield* new NothingToRestore({ message: "The sandbox ended without a snapshot." });
      }
      const restoredName = startedSandboxName(sandboxId.value, operationId);
      // A restored sandbox loses the tags, so it gets the label again once it has started.
      const restoredExternalId = yield* ModalSandbox.restoreSandbox({
        snapshotId: snapshotId.value,
        sandboxNameOverride: restoredName,
        sandboxNameOverrideType: "SANDBOX_NAME_OVERRIDE_TYPE_STRING",
      }).pipe(
        Effect.map((restored) => restored.sandboxId),
        Effect.catchIf(isNameInUse, () => runningByName(restoredName)),
      );
      yield* ModalSandbox.setSandboxTag({
        sandboxId: restoredExternalId,
        tags: [{ tagName: SANDBOX_LABEL, tagValue: sandboxId.value }],
      });
      return restoredExternalId;
    },
    asProviderCall("resume", CREATE_TIMEOUT),
  );

  return {
    providerId: Providers.Modal,
    create,
    state,
    pause,
    resume,
    destroy,

    // A connect token opens one port of one sandbox. Sent as Modal's cookie rather than as
    // `Authorization`, which stays the app's own. Not the V2 call, which also asks for a JWT.
    portEndpoint: ({ externalId, port }) =>
      ModalSandbox.sandboxCreateConnectToken({ sandboxId: externalId, port }).pipe(
        Effect.map(({ url, token }) => ({
          origin: Redacted.make(new URL(url).origin),
          headers: {},
          cookies: { [CONNECT_TOKEN_COOKIE]: token },
        })),
        asProviderCall("portEndpoint"),
      ),

    isPortClosed: isModalPortClosed,

    reservedPorts: [],

    // Modal builds an image from Dockerfile commands; the same steps answer the same image.
    // An image sbx built is the base of the new one under a tag its Dockerfile starts `FROM`.
    buildImage: Effect.fnUntraced(
      function* ({ from, steps, log }: Parameters<ProviderClient["buildImage"]>[0]) {
        const { appId } = yield* sandboxApp;
        const image = ImageSource.$match(from, {
          PublicImage: ({ image: publicImage }) => ({
            dockerfileCommands: dockerfileOf(publicImage, steps).split("\n"),
          }),
          BuiltImage: ({ reference }) => ({
            dockerfileCommands: dockerfileOf(BASE_IMAGE_TAG, steps).split("\n"),
            baseImages: [{ imageId: reference, dockerTag: BASE_IMAGE_TAG }],
          }),
        });
        const { imageId, buildResult } = yield* joinedImage(appId, image, log);
        yield* log(`Modal image ${imageId}\n`);
        if (buildResult.status === SUCCESS) {
          return ImageBuild.cases.Built.make({ reference: imageId });
        }
        return ImageBuild.cases.BuildFailed.make({
          message: buildResult.exception || `Modal's build ended ${buildResult.status}.`,
        });
      },
      asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
    ),

    // A Modal image is built or not; one that failed holds nothing, and a built one may be shared.
    discardBuild: () => Effect.void,

    // Kept: Modal answers identical builds with the same image, so another connection's or
    // template's build may hold this reference without having recorded it yet.
    deleteImage: () => Effect.void,

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runScript(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    webhooks: Option.none(),

    labelledSandboxes: sandboxApp.pipe(
      Effect.flatMap(({ appId }) => listedSandboxes({ appId })),
      asProviderCall("list"),
      Effect.map((sandboxes) =>
        sandboxes.flatMap((sandbox) => {
          const sandboxId = sandbox.tags.find((tag) => tag.tagName === SANDBOX_LABEL)?.tagValue;
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: sandbox.id }];
        }),
      ),
    ),

    checkKey: ModalSandbox.listSandbox({ tags: [{ tagName: SANDBOX_LABEL, tagValue: "" }] }).pipe(
      Effect.asVoid,
      asProviderCall("checkKey"),
    ),

    // A restored sandbox gets the label only after it starts, so one named after the sandbox
    // is a leak too.
    destroyLeaks: ({ sandboxId, keep }) =>
      sandboxApp.pipe(
        Effect.flatMap(({ appId }) => listedSandboxes({ appId })),
        asProviderCall("list"),
        Effect.flatMap((sandboxes) =>
          Effect.forEach(
            sandboxes.filter(isStartedFor(sandboxId)).filter((sandbox) => sandbox.id !== keep),
            (sandbox) => destroy(sandbox.id),
            { discard: true },
          ),
        ),
      ),
  };
};
