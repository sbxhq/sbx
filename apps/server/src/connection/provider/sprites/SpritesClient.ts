import * as Crypto from "node:crypto";

import * as Category from "@distilled.cloud/core/category";
import {
  DEFAULT_SPRITES_API_BASE_URL,
  SpritesCredentials,
} from "@distilled.cloud/fly-io/Credentials";
import * as SpritesApi from "@distilled.cloud/fly-io/sprites";
import {
  type OperationId,
  Providers,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type SandboxId,
  type SandboxSize,
  WebhookSetups,
} from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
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
  type CommandResult,
  ImageBuild,
  ImageSource,
  outputTailOf,
  OUTPUT_TAIL_CHARACTERS,
  type PortEndpoint,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  isPortClosedBy,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { cleanupCommand, commandArguments, commandScript, shellQuote } from "../shell.ts";

/** Sprites send no events about sprites; sbx reads them. */
export const SPRITES_WEBHOOK_SETUP = WebhookSetups.Unsupported;

/**
 * The Sprites 2 API, for the calls distilled's SDK doesn't have (fork, suspend, a checkpoint with
 * its own id, a sprite's size, services and tokens): the SDK speaks the API without a version,
 * which Sprites answers as Sprites 1.
 */
const SPRITES_API_VERSION = "2026-12-01";

/** Labels are plain strings and Sprites refuses `=` in one, so a label with a value is `<name>:<value>`. */
const SANDBOX_LABEL_PREFIX = `${SANDBOX_LABEL}:`;
const BUILD_LABEL_PREFIX = `${BUILD_LABEL}:`;

/**
 * What says sbx paused a sprite. A sandbox's sprite never sleeps on its own (its auto-idle is off,
 * since background processes don't keep a sprite awake and the tunnel's connector and an agent's
 * runner must keep running), so a suspended sprite without it was suspended by something else.
 */
const PAUSED_LABEL = "sbx-paused";

/**
 * How much of each id a sprite's name keeps: its random end. A sprite's name is part of its
 * per-service hostname (`<service>--<sprite>--default--<organization>.sprites.app`), one DNS label
 * of at most 63 characters. With 8 characters of each (40 random bits) the name is 21 characters,
 * which leaves room for a port's service name and an organization slug of up to 23 characters.
 */
const NAME_PART_CHARACTERS = 8;

const nameEndOf = (typeId: string) => typeId.slice(-NAME_PART_CHARACTERS);

/** The name every sprite started for the sandbox begins with. */
const sandboxSpritePrefix = (sandboxId: SandboxId) => `sbx-${nameEndOf(sandboxId)}-`;

/**
 * The name of the sprite an operation starts: the sandbox's and the operation's. Sprites refuse a
 * name in use, so a retried create finds the sprite the first started, while a later operation
 * never takes over an earlier one's, which may be parked as a dead letter for a person to destroy.
 */
const startedSpriteName = (sandboxId: SandboxId, operationId: OperationId) =>
  `${sandboxSpritePrefix(sandboxId)}${nameEndOf(operationId)}`;

/** Every attempt at a build starts a sprite of its own; all of them begin with this. */
const buildSpritePrefix = (buildId: string) => `${TEMPLATE_PREFIX}${buildId}-`;

const labelValue = (labels: ReadonlyArray<string> | undefined, prefix: string) =>
  Option.map(Option.fromUndefinedOr(labels?.find((label) => label.startsWith(prefix))), (label) =>
    label.slice(prefix.length),
  );

/**
 * A sprite a create of the sandbox started: labelled with it, or a fork that still carries its
 * template's labels, which the create replaces right after the fork.
 */
const isStartedFor = (sandboxId: SandboxId) => (sprite: SpritesApi.SpriteResponse) =>
  Option.match(labelValue(sprite.labels, SANDBOX_LABEL_PREFIX), {
    onNone: () => true,
    onSome: (labelledSandboxId) => labelledSandboxId === sandboxId,
  });

/**
 * A running sprite is `running`, even one sbx paused: a request or a command woke it, and it runs
 * until sbx pauses it again. A suspended sprite keeps its processes and memory and wakes on its
 * next request or command, so it is `paused` only when sbx suspended it. A warm or cold one has
 * stopped its processes (an explicit stop, or a sprite that couldn't suspend), so it is `paused`
 * and a resume starts the app again.
 */
const stateOf = (sprite: SpritesApi.SpriteResponse): Option.Option<ProviderSandboxState> => {
  if (sprite.status === "deleting") return Option.none();
  if (sprite.status === "error") return Option.some(ProviderSandboxStates.Failed);
  if (sprite.status === "running") return Option.some(ProviderSandboxStates.Running);
  const pausedBySbx = (sprite.labels ?? []).includes(PAUSED_LABEL);
  if (sprite.status === "suspended" && !pausedBySbx) {
    return Option.some(ProviderSandboxStates.Running);
  }
  return Option.some(ProviderSandboxStates.Paused);
};

/** An image's reference: the template sprite and its checkpoint, which a create forks. */
const referenceOf = (templateName: string, checkpointId: string) =>
  `${templateName}/${checkpointId}`;

/** What every checkpoint sbx makes is called, so a template keeps sbx's apart from any other. */
const CHECKPOINT_ID_PREFIX = "sbx-";

/**
 * A build's checkpoint is named after the build: Sprites refuse an id in use, so a retried build
 * finds the checkpoint the first made, and every build of a template has its own.
 */
const checkpointIdOf = (buildId: string) => `${CHECKPOINT_ID_PREFIX}${buildId}`;

/** The template sprites, every full build's own sprite. */
const TEMPLATE_PREFIX = "sbx-build-";

const servicesUrl = (spriteName: string) =>
  `${DEFAULT_SPRITES_API_BASE_URL}/sprites/${spriteName}/services`;

/** The per-service hostname's service for a port: lowercase letters and digits, no `sprite` start. */
const portServiceName = (port: number) => `p${port}`;

/**
 * A port nothing listens on: no process accepted the connection, or none started listening while
 * the sprite woke.
 */
const isSpritesPortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["service_unreachable"] },
  { status: 503, bodyIncludes: ["service_start_timeout"] },
]);

/** How long one poll of a command waits in the sprite: under the 30 seconds Sprites gives an exec. */
const POLL_SECONDS = 20;

/** How long one poll of a build's step waits: its output so far is only read between polls. */
const LIVE_POLL_SECONDS = 3;

/** How long after a failed poll the next one is sent. */
const POLL_RETRY_INTERVAL = Duration.seconds(2);

const EXEC_DIRECTORY_PREFIX = "/tmp/sbx-exec-";

/** An ended command's directory this old was left by a server that never read it. */
const STRAY_RESULT_MINUTES = 10;

/**
 * A directory without an exit code this old is from a runner that died with its sprite (a cold
 * stop): no command runs this long, as the deadline in the sprite ends it first.
 */
const STRAY_COMMAND_MINUTES = 2 * BUILD_TIMEOUT_MINUTES;

/**
 * Runs the command in the background, as the sandbox user once it exists (sprites run commands as
 * their own `sprite` user, which has `sudo`), from the script file it opens and deletes first.
 * `$0` is the command's directory; its exit code is written last, so a poll that sees it sees the
 * whole output.
 */
const COMMAND_RUNNER = [
  'exec 3<"$0/script"',
  'rm -f "$0/script"',
  `if id -u ${SANDBOX_USER} >/dev/null 2>&1; then`,
  `  sudo -u ${SANDBOX_USER} -H -- "$@" <&3 >"$0/output" 2>&1`,
  "else",
  '  "$@" <&3 >"$0/output" 2>&1',
  "fi",
  'echo "$?" >"$0/exit.tmp"',
  'mv "$0/exit.tmp" "$0/exit"',
].join("\n");

/**
 * Writes the script from stdin into a directory only its owner reads and starts the runner
 * detached, so the call returns at once: an exec Sprites ends after 30 seconds. A start sent again
 * after a lost answer finds the directory and starts nothing. It first removes what earlier
 * commands left: their output can hold secrets.
 */
const START_COMMAND = [
  "exec 2>&1",
  `for exited in $(find /tmp -maxdepth 2 -path '${EXEC_DIRECTORY_PREFIX}*/exit' -mmin +${STRAY_RESULT_MINUTES} 2>/dev/null); do rm -rf "\${exited%/exit}"; done`,
  `find /tmp -maxdepth 1 -type d -name 'sbx-exec-*' -mmin +${STRAY_COMMAND_MINUTES} -exec rm -rf {} + 2>/dev/null`,
  'directory="$1"',
  "shift",
  // Only the directory and the script are private: the command itself runs with the default umask.
  '(umask 077 && mkdir "$directory") 2>/dev/null || exit 0',
  '(umask 077 && cat >"$directory/script") || exit 1',
  `setsid bash -c ${shellQuote(COMMAND_RUNNER)} "$directory" "$@" </dev/null >/dev/null 2>&1 &`,
].join("\n");

const RUNNING = "running";
const EXITED = "exit ";
const LOST = "lost";

/**
 * Waits up to `$2` seconds for the command in `$1` to end, then says `running` or `exit <code>`, and
 * the end of its output in base64: the answer's frames can split a character, and their stream ids
 * stay in the text, so only ASCII comes back whole. The end is cut in bytes, enough for
 * `OUTPUT_TAIL_CHARACTERS` characters of any width. It leaves the directory, so a poll sent again
 * after a lost answer reads the same result; `runScript` removes it once it has the result.
 */
const POLL_COMMAND = [
  "exec 2>/dev/null",
  `if [ ! -d "$1" ]; then echo ${LOST}; exit 0; fi`,
  'for _ in $(seq "$2"); do [ -e "$1/exit" ] && break; sleep 1; done',
  `if [ -e "$1/exit" ]; then echo "${EXITED}$(cat "$1/exit")"; else echo ${RUNNING}; fi`,
  `tail -c ${OUTPUT_TAIL_CHARACTERS * 4} "$1/output" | base64 -w 0`,
].join("\n");

/**
 * distilled reads Sprites' exec answer as one frame, so the stream id that starts each later frame
 * stays in the text; it is dropped here.
 */
const outputOf = (execResult: SpritesApi.ExecResult) =>
  `${execResult.stdout ?? ""}${execResult.stderr ?? ""}`
    .replaceAll("\u0001", "")
    .replaceAll("\u0002", "");

/** One line of a Sprites 2 stream: progress, the final event, or why the operation failed. */
const StreamEvent = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(
    Schema.Union([
      Schema.String,
      Schema.Struct({
        code: Schema.optionalKey(Schema.String),
        message: Schema.optionalKey(Schema.String),
      }),
    ]),
  ),
});
type StreamEvent = typeof StreamEvent.Type;

const decodeStreamEvent = Schema.decodeUnknownOption(Schema.fromJsonString(StreamEvent));

/** A sprite's services as the Sprites 2 API lists them: where each listens and its own URL. */
const SpriteServices = Schema.Struct({
  data: Schema.Record(
    Schema.String,
    Schema.Struct({
      endpoint: Schema.NullOr(Schema.Struct({ port: Schema.optionalKey(Schema.Int) })),
      public_url: Schema.optionalKey(Schema.String),
    }),
  ),
});

const decodeSpriteServices = Schema.decodeUnknownEffect(Schema.fromJsonString(SpriteServices));

/** A token Sprites minted: shown once. */
const CreatedToken = Schema.Struct({ token: Schema.String });

const decodeCreatedToken = Schema.decodeUnknownEffect(Schema.fromJsonString(CreatedToken));

/** How long a service's token lives. */
const SERVICE_TOKEN_SECONDS = 3600;

/**
 * A token is handed out only while it has this long left, longer than anything that keeps an
 * endpoint (a preview keeps one for 5 minutes).
 */
const SERVICE_TOKEN_MARGIN_MILLISECONDS = Duration.toMillis(Duration.minutes(15));

const streamErrorOf = (streamEvent: StreamEvent) => {
  if (streamEvent.error === undefined) return Option.none<string>();
  if (typeof streamEvent.error === "string") return Option.some(streamEvent.error);
  return Option.some(
    [streamEvent.error.code, streamEvent.error.message].filter(Boolean).join(": ") ||
      "Sprites reported an error.",
  );
};

const providerFailure = (
  operation: string,
  callFailure: CallFailure,
  retryable: boolean,
  message: string,
) =>
  new ProviderError({
    providerId: Providers.Sprites,
    operation,
    failure: callFailure,
    retryable,
    message,
  });

/** What an answer's status means, in the words of distilled's errors for the other calls. */
const failureOfStatus = (operation: string, status: number, body: string) => {
  const message = body.slice(0, OUTPUT_TAIL_CHARACTERS) || `Sprites answered ${status}.`;
  if (status === 401) return providerFailure(operation, "unauthorized", false, message);
  // A 403 refuses this call, not the key: a key that can't mint a scoped token still works.
  if (status === 403) return providerFailure(operation, "rejected", false, message);
  if (status === 404) return providerFailure(operation, "not-found", false, message);
  // A fork whose source is busy and a name still being deleted are both 409s worth retrying.
  if (status === 409) return providerFailure(operation, "rejected", true, message);
  if (status === 429) return providerFailure(operation, "quota", true, message);
  if (status >= 500) return providerFailure(operation, "unavailable", true, message);
  return providerFailure(operation, "rejected", false, message);
};

/** Commands wake a sleeping sprite; this one does only that. */
const wake = (spriteName: string) =>
  SpritesApi.execCommand({ name: spriteName, cmd: ["true"] }).pipe(Effect.asVoid);

const relabel = (spriteName: string, labels: ReadonlyArray<string>) =>
  SpritesApi.updateSprite({ name: spriteName, labels: [...labels] }).pipe(Effect.asVoid);

/** A sprite Sprites is still deleting answers a delete 409; tried again, it's gone. */
const isDeleteConflict = (error: { readonly _tag: string }) =>
  // oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list Conflict, so neither catchTag nor a guard can name it
  error._tag === "Conflict" || ("status" in error && error.status === 409);

const deleteSprite = (spriteName: string) =>
  SpritesApi.deleteSprite({ name: spriteName }).pipe(
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
    Effect.catchIf(isDeleteConflict, (conflict) =>
      Effect.fail(
        providerFailure("destroy", "rejected", true, conflict.message ?? "Sprites answered 409."),
      ),
    ),
  );

const spritesNamed = (prefix: string) =>
  SpritesApi.listSprites.items({ prefix }).pipe(Stream.runCollect);

/** The template sprite and checkpoint in a reference `buildImage` returned. */
const templateOf = Effect.fnUntraced(function* (operation: string, reference: string) {
  const separator = reference.lastIndexOf("/");
  if (separator <= 0) {
    return yield* providerFailure(
      operation,
      "rejected",
      false,
      `${reference} isn't a Sprites image.`,
    );
  }
  return {
    templateName: reference.slice(0, separator),
    checkpointId: reference.slice(separator + 1),
  };
});

/**
 * Runs a script in the sprite and waits for it to end. Sprites stop an exec after 30 seconds, so
 * one exec starts the command in the background with the script on stdin, and others poll it,
 * each for up to `POLL_SECONDS` (`LIVE_POLL_SECONDS` when `onOutput` hears the output so far); an exec in progress also keeps the sprite awake.
 */
const runScript = Effect.fnUntraced(function* (
  spriteName: string,
  script: string,
  timeout: Duration.Duration,
  onOutput?: (outputTail: string) => void,
) {
  const directory = `${EXEC_DIRECTORY_PREFIX}${Crypto.randomUUID()}`;
  const started = yield* SpritesApi.execCommand({
    name: spriteName,
    cmd: ["bash", "-c", START_COMMAND, "sbx-exec", directory, ...commandArguments(script, timeout)],
    stdin: true,
    body: script,
  });
  const removeDirectory = cleanupCommand(
    SpritesApi.execCommand({ name: spriteName, cmd: ["rm", "-rf", directory] }),
  );
  const startExitCode = started.exit_code ?? 0;
  if (startExitCode !== 0) {
    yield* removeDirectory;
    const notStarted: CommandResult = {
      exitCode: startExitCode,
      outputTail: outputTailOf(outputOf(started)),
    };
    return notStarted;
  }
  // A poll that fails is sent again for the same command until its deadline: failing the call
  // instead would have a retry start a second copy while the first still runs.
  const pollDeadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(timeout);
  let pollSeconds = POLL_SECONDS;
  if (onOutput !== undefined) pollSeconds = LIVE_POLL_SECONDS;
  const poll = SpritesApi.execCommand({
    name: spriteName,
    cmd: ["bash", "-c", POLL_COMMAND, "sbx-poll", directory, String(pollSeconds)],
  }).pipe(
    Effect.retry({
      schedule: Schedule.spaced(POLL_RETRY_INTERVAL),
      while: (pollFailure) =>
        Clock.currentTimeMillis.pipe(
          Effect.map(
            (now) =>
              now < pollDeadline &&
              (Category.isTransientError(pollFailure) || Category.isRetryable(pollFailure)),
          ),
        ),
    }),
  );
  let commandResult = Option.none<CommandResult>();
  while (Option.isNone(commandResult)) {
    const polled = yield* poll;
    const [status = "", ...output] = outputOf(polled).split("\n");
    const outputTail = outputTailOf(Buffer.from(output.join(""), "base64").toString("utf8"));
    if (status === RUNNING) {
      onOutput?.(outputTail);
      continue;
    }
    const exitCode = Number.parseInt(status.slice(EXITED.length), 10);
    if (!status.startsWith(EXITED) || Number.isNaN(exitCode)) {
      return yield* providerFailure(
        "exec",
        "unknown",
        false,
        `The command's directory is gone from the sprite (${status || "no answer"}).`,
      );
    }
    commandResult = Option.some({
      exitCode,
      outputTail,
    });
  }
  yield* removeDirectory;
  return commandResult.value;
});

/** The ids of a sprite's checkpoints, or none when the sprite is gone. */
const checkpointIdsOf = (spriteName: string) =>
  SpritesApi.listCheckpoints({ name: spriteName }).pipe(
    Effect.map((checkpoints) => Option.some((checkpoints ?? []).map(({ id }) => id))),
    Effect.catchTag("NotFound", () => Effect.succeed(Option.none<Array<string>>())),
  );

const hasCheckpoint = (spriteName: string, checkpointId: string) =>
  checkpointIdsOf(spriteName).pipe(
    Effect.map(Option.exists((checkpointIds) => checkpointIds.includes(checkpointId))),
  );

/** Deleting a checkpoint runs in the sprite, so it is woken first; one that is gone succeeds. */
const deleteCheckpoint = (spriteName: string, checkpointId: string) =>
  wake(spriteName).pipe(
    Effect.andThen(SpritesApi.deleteCheckpoint({ name: spriteName, checkpoint_id: checkpointId })),
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );

/**
 * The image a build made already, found by its checkpoint: in the template a refresh started from,
 * or in a sprite of a full build's own. A full build cut off before its checkpoint leaves a sprite
 * without one, which a retry replaces.
 */
const builtReference = Effect.fnUntraced(function* (buildId: string, imageSource: ImageSource) {
  const checkpointId = checkpointIdOf(buildId);
  let candidates: ReadonlyArray<string> = [];
  if (ImageSource.$is("BuiltImage")(imageSource)) {
    const { templateName } = yield* templateOf("buildImage", imageSource.reference);
    candidates = [templateName];
  } else {
    candidates = (yield* spritesNamed(buildSpritePrefix(buildId))).map(({ name }) => name);
  }
  for (const spriteName of candidates) {
    if (yield* hasCheckpoint(spriteName, checkpointId)) {
      return Option.some(referenceOf(spriteName, checkpointId));
    }
  }
  return Option.none<string>();
});

const discardBuildSprites = (buildId: string) =>
  spritesNamed(buildSpritePrefix(buildId)).pipe(
    Effect.flatMap((sprites) =>
      Effect.forEach(sprites, (sprite) => deleteSprite(sprite.name), { discard: true }),
    ),
  );

/**
 * What a build left: a full build's sprites, or the checkpoint a refresh made in its template,
 * which nothing recorded.
 */
const discardBuild = Effect.fnUntraced(function* (buildId: string) {
  yield* discardBuildSprites(buildId);
  const checkpointId = checkpointIdOf(buildId);
  for (const template of yield* spritesNamed(TEMPLATE_PREFIX)) {
    if (yield* hasCheckpoint(template.name, checkpointId)) {
      yield* deleteCheckpoint(template.name, checkpointId);
    }
  }
});

/**
 * Deletes an image's checkpoint, and its template once none of sbx's checkpoints is left there.
 * Sandboxes forked from either keep running: a fork has its own copy of the files.
 */
const deleteImage = Effect.fnUntraced(function* (reference: string) {
  const { templateName, checkpointId } = yield* templateOf("deleteImage", reference);
  const checkpointIds = yield* checkpointIdsOf(templateName);
  if (Option.isNone(checkpointIds)) return;
  if (checkpointIds.value.includes(checkpointId)) {
    yield* deleteCheckpoint(templateName, checkpointId);
  }
  const othersLeft = checkpointIds.value.some(
    (otherId) => otherId !== checkpointId && otherId.startsWith(CHECKPOINT_ID_PREFIX),
  );
  if (!othersLeft) yield* deleteSprite(templateName);
});

/**
 * Fly.io Sprites: persistent microVMs that suspend on their own when idle and wake on the next
 * request or command. Every call goes through distilled's SDK, which speaks the Sprites 1 API,
 * except those it doesn't have, which go to the Sprites 2 API directly.
 *
 * Sprites have no images. A build replays the steps in a sprite of its own and checkpoints it; that
 * sprite is the template, and the image's reference is the template and its checkpoint. A refresh
 * replays its steps in the same template and checkpoints it again, so a template is never a fork:
 * Sprites limit a fork's own forks to 100 and a chain of forks to 8. A create forks the checkpoint
 * into a new sprite (Sprites 2 only), which shares the template's unchanged storage. A pause labels
 * the sprite paused and suspends it, keeping its memory; a resume removes the label and wakes it
 * with a command.
 */
export const SpritesClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  const asProviderCall = providerCalls(
    Providers.Sprites,
    Context.make(SpritesCredentials, Effect.succeed({ token: configuration.apiKey })).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  /** A Sprites 2 call, for what distilled's SDK doesn't speak: its answer's text, or a failure. */
  const sprites2Call = Effect.fnUntraced(function* (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const response = yield* configuration.httpClient
      .execute(
        request.pipe(
          HttpClientRequest.bearerToken(configuration.apiKey),
          HttpClientRequest.setHeader("Sprites-Api-Version", SPRITES_API_VERSION),
        ),
      )
      .pipe(
        Effect.mapError(({ message }) => providerFailure(operation, "unavailable", true, message)),
      );
    const text = yield* response.text.pipe(
      Effect.mapError(({ message }) => providerFailure(operation, "unavailable", true, message)),
    );
    if (response.status < 200 || response.status >= 300) {
      return yield* failureOfStatus(operation, response.status, text);
    }
    return text;
  });

  /**
   * POSTs to a Sprites 2 endpoint that streams NDJSON. The stream can fail after a 200, in an
   * `error` event, which fails the call too.
   */
  const postStreamed = Effect.fnUntraced(function* (
    operation: string,
    path: string,
    body: Readonly<Record<string, string | boolean>>,
  ) {
    const text = yield* sprites2Call(
      operation,
      HttpClientRequest.post(`${DEFAULT_SPRITES_API_BASE_URL}${path}`).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    );
    const streamEvents = text
      .split("\n")
      .flatMap((line) => Option.toArray(decodeStreamEvent(line)));
    for (const streamEvent of streamEvents) {
      const streamError = streamErrorOf(streamEvent);
      if (Option.isSome(streamError)) {
        return yield* providerFailure(operation, "unknown", true, streamError.value);
      }
    }
    return streamEvents;
  });

  /**
   * Forks a checkpoint into a new sprite, which starts stopped. A fork sent again after a lost
   * answer is refused for the name, and finds the sprite the first made.
   */
  const fork = (templateName: string, checkpointId: string, spriteName: string) =>
    postStreamed("fork", `/sprites/${templateName}/fork`, {
      id: checkpointId,
      new_sprite_name: spriteName,
    }).pipe(
      Effect.catch((forkFailure) =>
        SpritesApi.getSprite({ name: spriteName }).pipe(
          Effect.asVoid,
          Effect.catchTag("NotFound", () => Effect.fail(forkFailure)),
        ),
      ),
    );

  /**
   * Checkpoints a sprite under the build's id. A checkpoint sent again after a lost answer is
   * refused for the id, and finds the checkpoint the first made.
   */
  const checkpoint = (spriteName: string, checkpointId: string, comment: string) =>
    postStreamed("checkpoint", `/sprites/${spriteName}/checkpoint`, {
      id: checkpointId,
      comment,
    }).pipe(
      Effect.catch((checkpointFailure) =>
        hasCheckpoint(spriteName, checkpointId).pipe(
          Effect.flatMap((checkpointed) => {
            if (checkpointed) return Effect.void;
            return Effect.fail(checkpointFailure);
          }),
        ),
      ),
    );

  /**
   * Readies the sprite a build runs its steps in and returns its name. A refresh restores its
   * template to the checkpoint it starts from: that replaces only the template's files, so its
   * checkpoints stay, and with them the previous image and every sandbox forked from it, and a retry
   * restores again. A full build starts a sprite of its own, which must be on Sprites 2: only that
   * forks a checkpoint into a sandbox.
   */
  const startBuild = Effect.fnUntraced(function* (
    buildId: string,
    imageSource: ImageSource,
    log: (text: string) => Effect.Effect<void>,
  ) {
    if (ImageSource.$is("BuiltImage")(imageSource)) {
      const { templateName, checkpointId } = yield* templateOf("buildImage", imageSource.reference);
      yield* log(`Restoring ${templateName} to ${checkpointId}\n`);
      // A restore runs in the sprite, so an idle template is woken first; distilled's restore reads
      // a one-line answer as one event instead of a list of them.
      yield* wake(templateName);
      yield* postStreamed(
        "restore",
        `/sprites/${templateName}/checkpoints/${checkpointId}/restore`,
        {},
      );
      return templateName;
    }
    yield* discardBuildSprites(buildId);
    const buildSpriteName = `${buildSpritePrefix(buildId)}${Crypto.randomBytes(3).toString("hex")}`;
    yield* log(`Sprites start from their own Ubuntu image, not ${imageSource.image}.\n`);
    const buildSprite = yield* SpritesApi.createSprite({
      name: buildSpriteName,
      labels: [`${BUILD_LABEL_PREFIX}${buildId}`],
      url_settings: { auth: "sprite" },
      start: true,
      wait_for_capacity: true,
    });
    if (buildSprite.backend !== "sprites_2") {
      return yield* providerFailure(
        "buildImage",
        "unsupported",
        false,
        `Sprites made ${buildSpriteName} on ${buildSprite.backend ?? "a backend it doesn't name"}, not sprites_2: only Sprites 2 forks a checkpoint into a sandbox. Choose Sprites 2 for new sprites in the organization's settings at Sprites.`,
      );
    }
    return buildSpriteName;
  });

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
      const { templateName, checkpointId } = yield* templateOf("create", image);
      const spriteName = startedSpriteName(sandboxId, operationId);
      yield* fork(templateName, checkpointId, spriteName);
      // A fork has its template's size, auto-idle and labels, which these replace before its first
      // start. sbx pauses an idle sandbox itself.
      yield* sprites2Call(
        "create",
        HttpClientRequest.put(`${DEFAULT_SPRITES_API_BASE_URL}/sprites/${spriteName}`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            config: {
              max_cpus: SANDBOX_SIZES[size].cpu,
              max_ram_gb: SANDBOX_SIZES[size].memoryMegabytes / 1024,
              auto_idle: false,
            },
          }),
        ),
      );
      yield* relabel(spriteName, [`${SANDBOX_LABEL_PREFIX}${sandboxId}`]);
      yield* wake(spriteName);
      return spriteName;
    },
    asProviderCall("create", CREATE_TIMEOUT),
  );

  const state = (externalId: string) =>
    SpritesApi.getSprite({ name: externalId }).pipe(
      Effect.map(stateOf),
      Effect.catchTag("NotFound", () => Effect.succeedNone),
      asProviderCall("state"),
    );

  // Suspending a sprite that is asleep already leaves it as it is.
  const pause = Effect.fnUntraced(function* (externalId: string) {
    const sprite = yield* SpritesApi.getSprite({ name: externalId });
    const labels = sprite.labels ?? [];
    if (!labels.includes(PAUSED_LABEL)) yield* relabel(externalId, [...labels, PAUSED_LABEL]);
    yield* postStreamed("pause", `/sprites/${externalId}/suspend`, {});
  }, asProviderCall("pause"));

  const resume = Effect.fnUntraced(function* ({ externalId }: { readonly externalId: string }) {
    const sprite = yield* SpritesApi.getSprite({ name: externalId });
    const labels = sprite.labels ?? [];
    if (labels.includes(PAUSED_LABEL)) {
      yield* relabel(
        externalId,
        labels.filter((label) => label !== PAUSED_LABEL),
      );
    }
    yield* wake(externalId);
    return externalId;
  }, asProviderCall("resume"));

  const destroy = (externalId: string) => deleteSprite(externalId).pipe(asProviderCall("destroy"));

  /** The URL of the port's service, when the sprite has one for the port. */
  const listedServiceUrl = Effect.fnUntraced(function* (
    externalId: string,
    serviceName: string,
    port: number,
  ) {
    const text = yield* sprites2Call(
      "portEndpoint",
      HttpClientRequest.get(servicesUrl(externalId)),
    );
    const spriteServices = yield* decodeSpriteServices(text).pipe(
      Effect.mapError(({ message }) => providerFailure("portEndpoint", "unknown", false, message)),
    );
    const service = spriteServices.data[serviceName];
    if (service === undefined || service.endpoint?.port !== port) return Option.none<string>();
    return Option.fromUndefinedOr(service.public_url);
  });

  /**
   * Each port is a service of its own, with only an endpoint: the app's own process listens, and
   * Sprites routes the service's URL to that port.
   */
  const serviceUrl = Effect.fnUntraced(function* (
    externalId: string,
    serviceName: string,
    port: number,
  ) {
    const listedUrl = yield* listedServiceUrl(externalId, serviceName, port);
    if (Option.isSome(listedUrl)) return listedUrl;
    yield* sprites2Call(
      "portEndpoint",
      HttpClientRequest.put(`${servicesUrl(externalId)}/${serviceName}`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ endpoint: { port, protocol: "http" } }),
      ),
    );
    return yield* listedServiceUrl(externalId, serviceName, port);
  });

  /** Tokens for one service of one sprite, by `<sprite>/<service>`, kept in memory only. */
  const serviceTokens = new Map<
    string,
    { readonly token: Redacted.Redacted; readonly expiresAt: number }
  >();

  /**
   * A token that reaches only this service of this sprite, through its URL: a child of the
   * organization's token, which never leaves sbx. Sprites keep the token from the app.
   */
  const serviceToken = Effect.fnUntraced(function* (
    externalId: string,
    serviceName: string,
    port: number,
  ) {
    const key = `${externalId}/${serviceName}`;
    const now = yield* Clock.currentTimeMillis;
    const cached = serviceTokens.get(key);
    if (cached !== undefined && cached.expiresAt - now > SERVICE_TOKEN_MARGIN_MILLISECONDS) {
      return cached.token;
    }
    const text = yield* sprites2Call(
      "portEndpoint",
      HttpClientRequest.post(`${DEFAULT_SPRITES_API_BASE_URL}/tokens`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          description: `sbx ${key}`,
          ttl: SERVICE_TOKEN_SECONDS,
          sprites: { [externalId]: ["proxy"] },
          services: { [serviceName]: [port] },
          privileges: ["service.proxy"],
        }),
      ),
    );
    const createdToken = yield* decodeCreatedToken(text).pipe(
      Effect.mapError(() =>
        providerFailure("portEndpoint", "unknown", false, "Sprites answered with no token."),
      ),
    );
    const token = Redacted.make(createdToken.token);
    serviceTokens.set(key, { token, expiresAt: now + SERVICE_TOKEN_SECONDS * 1000 });
    return token;
  });

  const portEndpoint = Effect.fnUntraced(function* ({
    externalId,
    port,
  }: Parameters<ProviderClient["portEndpoint"]>[0]) {
    const serviceName = portServiceName(port);
    const publicUrl = yield* serviceUrl(externalId, serviceName, port);
    if (Option.isNone(publicUrl)) {
      return yield* providerFailure(
        "portEndpoint",
        "unknown",
        true,
        `Sprites lists no URL for port ${port} yet.`,
      );
    }
    const token = yield* serviceToken(externalId, serviceName, port);
    const endpoint: PortEndpoint = {
      origin: Redacted.make(new URL(publicUrl.value).origin),
      headers: { Authorization: Redacted.make(`Bearer ${Redacted.value(token)}`) },
      cookies: {},
    };
    return endpoint;
  }, asProviderCall("portEndpoint"));

  // A step that fails leaves a refreshed template as it is: only its checkpoints are images, and
  // the next refresh restores one first.
  const buildImage = Effect.fnUntraced(
    function* ({ buildId, name, from, steps, log }: Parameters<ProviderClient["buildImage"]>[0]) {
      const built = yield* builtReference(buildId, from);
      if (Option.isSome(built)) {
        return ImageBuild.cases.Built.make({ reference: built.value });
      }
      const buildSpriteName = yield* startBuild(buildId, from, log);
      yield* log(`Sprite ${buildSpriteName}\n`);
      const stepFailure = yield* replayImageSteps(
        steps,
        (command, cwd, onOutput) =>
          runScript(
            buildSpriteName,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
            onOutput,
          ),
        log,
      );
      if (Option.isSome(stepFailure)) {
        if (ImageSource.$is("PublicImage")(from)) {
          yield* deleteSprite(buildSpriteName).pipe(Effect.ignore);
        }
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      const checkpointId = checkpointIdOf(buildId);
      yield* log(`▸ checkpointing ${buildSpriteName} as ${checkpointId}\n`);
      yield* checkpoint(buildSpriteName, checkpointId, name);
      return ImageBuild.cases.Built.make({ reference: referenceOf(buildSpriteName, checkpointId) });
    },
    asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
  );

  return {
    providerId: Providers.Sprites,
    create,
    state,
    pause,
    resume,
    destroy,
    buildImage,

    discardBuild: ({ buildId }) => discardBuild(buildId).pipe(asProviderCall("discardBuild")),

    deleteImage: (reference) => deleteImage(reference).pipe(asProviderCall("deleteImage")),

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runScript(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    portEndpoint,

    isPortClosed: isSpritesPortClosed,

    reservedPorts: [],

    webhooks: Option.none(),

    labelledSandboxes: SpritesApi.listSprites.items({}).pipe(
      Stream.runCollect,
      asProviderCall("list"),
      Effect.map((sprites) =>
        // A sprite being deleted is gone, as `state` reads it.
        sprites.flatMap((sprite) => {
          if (Option.isNone(stateOf(sprite))) return [];
          return Option.match(labelValue(sprite.labels, SANDBOX_LABEL_PREFIX), {
            onNone: () => [],
            onSome: (sandboxId) => [{ sandboxId, externalId: sprite.name }],
          });
        }),
      ),
    ),

    checkKey: SpritesApi.listSprites({ max_results: 1 }).pipe(
      Effect.asVoid,
      asProviderCall("checkKey"),
    ),

    destroyLeaks: ({ sandboxId, keep }) =>
      spritesNamed(sandboxSpritePrefix(sandboxId)).pipe(
        Effect.flatMap((sprites) =>
          Effect.forEach(
            sprites.filter(isStartedFor(sandboxId)).filter((sprite) => sprite.name !== keep),
            (sprite) => deleteSprite(sprite.name),
            { discard: true },
          ),
        ),
        asProviderCall("destroyLeaks"),
      ),
  };
};
