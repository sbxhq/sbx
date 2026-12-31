import * as Crypto from "node:crypto";

import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/vercel/Credentials";
import * as Projects from "@distilled.cloud/vercel/projects";
import * as Sandboxes from "@distilled.cloud/vercel/sandboxes";
import * as Teams from "@distilled.cloud/vercel/teams";
import {
  type AccountSettings,
  type OperationId,
  PROCESS_API_PORT,
  Providers,
  SANDBOX_SIZES,
  SANDBOX_USER,
  type SandboxId,
  type SandboxSize,
  WEBSOCAT_PORT,
  WebhookSetups,
} from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
// oxlint-disable-next-line sbx/no-shared-lookups -- a known gap: the client outlives a request, so one cancelled while it adds a port blocks later additions until the client is made again
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallFailure, type CallGuards } from "../../../external/calls.ts";
import { ProviderError, providerCalls } from "../ProviderError.ts";
import { replayImageSteps } from "../image.ts";
import {
  BUILD_LABEL,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  isPortClosedBy,
  OUTPUT_TAIL_CHARACTERS,
  outputTailOf,
  type ProviderClient,
  type ProviderSandboxState,
  ProviderSandboxStates,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { cleanupCommand, commandArguments, commandScript, runWithOutputInFile } from "../shell.ts";

/** Vercel sends lifecycle webhooks, but sbx reads a sandbox's state instead. */
export const VERCEL_WEBHOOK_SETUP = WebhookSetups.Unsupported;

/**
 * What a build starts from: Vercel boots only images in its own registry, and its Ubuntu image
 * (Ubuntu with `sudo` for its `ubuntu` user) is the closest to the one sbx's base image names.
 */
const UBUNTU_IMAGE = "vcr.vercel.com/vercel/sandbox/ubuntu:latest";

/**
 * How long a session runs before Vercel stops it, from its start or resume: the longest every plan
 * allows (Hobby's 45 minutes). Commands and previews extend it while they use it, as far as the
 * plan lets them; sbx pauses a sandbox unused for its TTL first.
 */
const SESSION_LIFETIME = Duration.minutes(45);

/** A session is extended once it has less than this left, so not on every preview request. */
const LIFETIME_LOW = Duration.minutes(30);

/** What an extension adds beyond what the session needs. */
const LIFETIME_HEADROOM = Duration.minutes(15);

/** The longest Vercel lets a command run. */
const LONGEST_COMMAND = Duration.hours(5);

/**
 * How long one wait for a command holds its request: Vercel closes a connection that carries no
 * data for 340 seconds, and the wait sends nothing until the command ends.
 */
const COMMAND_WAIT = Duration.minutes(5);

/** Raw bytes of a script per stdin write: Vercel takes at most about 700 KB of base64 a request. */
const STDIN_CHUNK_BYTES = 384 * 1024;

/** The most Vercel lists a page. */
const PAGE_SIZE = 50;

/** sbx's own ports in the VM that sbx reaches from outside: SSH's websocat and the process API. */
const SBX_ROUTED_PORTS = [WEBSOCAT_PORT, PROCESS_API_PORT];

/** Vercel's edge answers a port nothing listens on with a 502 that names the error. */
const isVercelPortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["SANDBOX_NOT_LISTENING"] },
]);

/**
 * The sandbox a create starts: named after the sandbox and the operation. Vercel refuses a name in
 * use in the project, so a retried create finds the sandbox the first started, while a later
 * operation never takes over an earlier one's.
 */
const sandboxNamePrefix = (sandboxId: SandboxId) => `sbx-${sandboxId}-`;

const startedSandboxName = (sandboxId: SandboxId, operationId: OperationId) =>
  `${sandboxNamePrefix(sandboxId)}${operationId}`;

/** Every attempt at a build starts a sandbox of its own; all of them begin with this. */
const buildNamePrefix = (buildId: string) => `sbx-build-${buildId}-`;

/**
 * Vercel's session states, in our words. A session ends when it stops: a persistent sandbox's stop
 * saves its disk, which a resume boots a new session from, so a stopped one is paused.
 */
const SESSION_STATES: { readonly [Status in Sandboxes.SessionStatus]: ProviderSandboxState } = {
  pending: ProviderSandboxStates.Starting,
  running: ProviderSandboxStates.Running,
  snapshotting: ProviderSandboxStates.Pausing,
  stopping: ProviderSandboxStates.Pausing,
  stopped: ProviderSandboxStates.Paused,
  failed: ProviderSandboxStates.Failed,
  aborted: ProviderSandboxStates.Failed,
};

const resourcesOf = (sandboxSize: SandboxSize) => ({
  vcpus: SANDBOX_SIZES[sandboxSize].cpu,
  memory: SANDBOX_SIZES[sandboxSize].memoryMegabytes,
});

/** A sandbox or snapshot Vercel doesn't have. A 410 is a retired API version, not this. */
// oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's error types don't list NotFound, so neither catchTag nor a guard can name it
const isGone = (error: { readonly _tag: string }) => error._tag === "NotFound";

/**
 * Runs the command as the sandbox user once it exists (Vercel runs commands as its image's user,
 * who has `sudo`), with its stdin, the script. It first removes what commands whose runner died
 * left: their output can hold secrets.
 */
const commandRunnerOf = (live: boolean) =>
  [
    `find /tmp -maxdepth 1 -type f -name 'sbx-output-*' -mmin +${2 * BUILD_TIMEOUT_MINUTES} -delete 2>/dev/null`,
    runWithOutputInFile({
      run: `if id -u ${SANDBOX_USER} >/dev/null 2>&1; then sudo -u ${SANDBOX_USER} -H -- "$@"; else "$@"; fi`,
      tailBytes: OUTPUT_TAIL_CHARACTERS * 4,
      live,
    }),
  ].join("\n");

/** The project sbx keeps its sandboxes and snapshots in, made in the team when it is missing. */
const PROJECT_NAME = "sbx-sandboxes";

/** The teams a token reaches, as Vercel answers them; distilled types the body as anything. */
const TeamPage = Schema.Struct({
  teams: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});

const decodeTeamPage = Schema.decodeUnknownOption(TeamPage);

/** Where every call goes: the connection's team and sbx's project in it. */
type VercelScope = {
  readonly teamId: string;
  readonly projectId: string;
};

/** A snapshot list as Vercel answers it; distilled types its body as anything, and a status as these. */
const SnapshotPage = Schema.Struct({
  snapshots: Schema.Array(
    Schema.Struct({ id: Schema.String, status: Schema.Literals(["created", "deleted", "failed"]) }),
  ),
  pagination: Schema.Struct({ next: Schema.NullOr(Schema.String) }),
});

const decodeSnapshotPage = Schema.decodeUnknownOption(SnapshotPage);

/** One line of a command's log stream: output, or why the stream failed. */
const LogLine = Schema.Struct({
  stream: Schema.String,
  data: Schema.Union([
    Schema.String,
    Schema.Struct({ code: Schema.String, message: Schema.String }),
  ]),
});

const decodeLogLine = Schema.decodeUnknownOption(Schema.fromJsonString(LogLine));

const providerFailure = (
  operation: string,
  callFailure: CallFailure,
  retryable: boolean,
  message: string,
) =>
  new ProviderError({
    providerId: Providers.Vercel,
    operation,
    failure: callFailure,
    retryable,
    message,
  });

const textOf = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.mapError(({ message }) => providerFailure(operation, "unavailable", true, message)),
  );

/** A refusal about the connection's team, not its key, with Vercel's message. */
const teamRefusal = (message: string) =>
  new ProviderError({
    providerId: Providers.Vercel,
    operation: "findTeam",
    failure: "rejected",
    retryable: false,
    message,
    setting: "team",
  });

/**
 * Vercel's error answer: `{ error: { code, message } }`. A 403 for a token Vercel doesn't take says
 * so with `invalidToken` or `missingToken`; any other 403 is the token's scope refusing this call.
 */
const decodeErrorAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        message: Schema.String,
        invalidToken: Schema.optionalKey(Schema.Boolean),
        missingToken: Schema.optionalKey(Schema.Boolean),
      }),
    }),
  ),
);

/**
 * What an answer's status means, in the words of distilled's errors for the other calls, with
 * Vercel's message as it is.
 */
const failureOfStatus = (operation: string, status: number, body: string) => {
  const errorAnswer = decodeErrorAnswer(body);
  const message = Option.match(errorAnswer, {
    onNone: () => body.slice(0, OUTPUT_TAIL_CHARACTERS) || `Vercel answered ${status}.`,
    onSome: ({ error }) => error.message,
  });
  const isKeyRefusal = Option.exists(
    errorAnswer,
    ({ error }) => error.invalidToken === true || error.missingToken === true,
  );
  if (status === 401 || (status === 403 && isKeyRefusal)) {
    return providerFailure(operation, "unauthorized", false, message);
  }
  if (status === 404 || status === 410) {
    return providerFailure(operation, "not-found", false, message);
  }
  if (status === 429) return providerFailure(operation, "quota", true, message);
  if (status >= 500) return providerFailure(operation, "unavailable", true, message);
  return providerFailure(operation, "rejected", false, message);
};

/**
 * Vercel Sandbox: Firecracker microVMs in named, persistent sandboxes, through distilled's Vercel
 * SDK; only a command's log stream, which it doesn't read, is called directly.
 *
 * The connection's key is an access token, and its `team` setting the team sbx runs in, picked from
 * the teams the token reaches. Vercel keeps sandboxes in a project, so the client finds the team's
 * `sbx-sandboxes` project, making it when it is missing, and remembers it.
 *
 * A sandbox is a name in the project and runs as sessions, one at a time. A pause stops the session,
 * which saves the disk as a snapshot (not the memory, so the processes start again); a resume boots
 * a new session from it, under the same name. Vercel has no image builds sbx can drive: a build
 * replays the steps in a sandbox of its own and snapshots it, and the image's reference is the
 * snapshot, which every create starts from. Ports are public routes on the sandbox, at most 15:
 * sbx's own at create, and each app port the first time a preview asks for it.
 */
export const VercelClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
  readonly settings: AccountSettings;
}): ProviderClient => {
  const token = configuration.apiKey;
  const apiBaseUrl = configuration.apiUrl ?? DEFAULT_API_BASE_URL;
  const asProviderCall = providerCalls(
    Providers.Vercel,
    Context.make(Credentials, Effect.succeed({ token, apiBaseUrl })).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  /** The teams the token reaches. */
  const teamsOfToken = Effect.fnUntraced(function* () {
    // One page: a token in more teams than this is not one sbx expects.
    const answer = yield* Teams.getTeams({ limit: 100 });
    const teamPage = decodeTeamPage(answer);
    if (Option.isNone(teamPage)) {
      return yield* providerFailure(
        "listTeams",
        "unknown",
        false,
        "Vercel answered a list of teams sbx can't read.",
      );
    }
    if (teamPage.value.teams.length === 0) {
      return yield* providerFailure(
        "listTeams",
        "rejected",
        false,
        "This token reaches no Vercel team.",
      );
    }
    return teamPage.value.teams;
  });

  /** The connection's team; a client made before the team was picked can only list teams. */
  const settingsTeam = Effect.suspend(() => {
    const teamId = configuration.settings["team"];
    if (teamId === undefined) {
      return Effect.fail(providerFailure("findTeam", "rejected", false, "Choose the Vercel team."));
    }
    return Effect.succeed(teamId);
  });

  /** sbx's project in the team, made when it is missing; another create racing this one wins. */
  const projectIn = Effect.fnUntraced(function* (teamId: string) {
    const findProject = Projects.getProject({ idOrName: PROJECT_NAME, teamId }).pipe(
      Effect.map((project) => project.id),
    );
    return yield* findProject.pipe(
      Effect.catchIf(isGone, () =>
        Projects.createProject({ name: PROJECT_NAME, teamId }).pipe(
          Effect.map((project) => project.id),
          Effect.catchTag("Conflict", () => findProject),
        ),
      ),
    );
  });

  let resolvedScope = Option.none<VercelScope>();
  const portAdditions = Semaphore.makeUnsafe(1);

  /** The team and project, found once per client; a failure is tried again on the next call. */
  const scope = Effect.suspend(() => {
    if (Option.isSome(resolvedScope)) return Effect.succeed(resolvedScope.value);
    return Effect.gen(function* () {
      const teamId = yield* settingsTeam;
      // The token works (a bad one answers 401), so a refusal here is about the team: it names the
      // setting, which keeps a working key from being marked rejected.
      const projectId = yield* projectIn(teamId).pipe(
        Effect.catchTags({
          Forbidden: ({ message }) => Effect.fail(teamRefusal(message)),
          NotFound: ({ message }) => Effect.fail(teamRefusal(message)),
          BadRequest: ({ message }) => Effect.fail(teamRefusal(message)),
        }),
      );
      const vercelScope: VercelScope = { teamId, projectId };
      resolvedScope = Option.some(vercelScope);
      return vercelScope;
    });
  });

  const getSandbox = Effect.fnUntraced(function* (name: string, resume = false) {
    const { teamId, projectId } = yield* scope;
    return yield* Sandboxes.getNamedSandbox({ name, projectId, teamId, resume });
  });

  /** The project's sandboxes whose names begin with `namePrefix`, every page. */
  const sandboxesNamed = Effect.fnUntraced(function* (namePrefix: string | undefined) {
    const { teamId, projectId } = yield* scope;
    const listed: Array<Sandboxes.NamedSandbox> = [];
    let cursor: string | undefined;
    do {
      const page = yield* Sandboxes.listNamedSandboxes({
        project: projectId,
        teamId,
        limit: PAGE_SIZE,
        sortBy: "name",
        namePrefix,
        cursor,
      });
      listed.push(...page.sandboxes);
      cursor = page.pagination.next ?? undefined;
    } while (cursor !== undefined);
    return listed;
  });

  /** The snapshots a sandbox's sessions saved, every page; ones Vercel deleted aren't listed. */
  const snapshotsOf = Effect.fnUntraced(function* (name: string) {
    const { teamId, projectId } = yield* scope;
    const listed: Array<{ readonly id: string; readonly status: string }> = [];
    let cursor: string | undefined;
    do {
      const answer = yield* Sandboxes.listSessionSnapshots({
        project: projectId,
        name,
        teamId,
        limit: PAGE_SIZE,
        cursor,
      });
      const page = decodeSnapshotPage(answer);
      if (Option.isNone(page)) {
        return yield* providerFailure(
          "listSnapshots",
          "unknown",
          false,
          `Vercel answered a list of ${name}'s snapshots sbx can't read.`,
        );
      }
      listed.push(...page.value.snapshots.filter((snapshot) => snapshot.status !== "deleted"));
      cursor = page.value.pagination.next ?? undefined;
    } while (cursor !== undefined);
    return listed;
  });

  /**
   * Deletes a snapshot; one that is gone succeeds. Vercel refuses to delete a deleted snapshot
   * with a 400, so a refusal is checked against the snapshot itself.
   */
  const deleteSnapshot = Effect.fnUntraced(function* (snapshotId: string) {
    const { teamId } = yield* scope;
    yield* Sandboxes.deleteSessionSnapshot({ snapshotId, teamId }).pipe(
      Effect.catch((deleteFailure) =>
        Sandboxes.getSessionSnapshot({ snapshotId, teamId }).pipe(
          Effect.flatMap(({ snapshot }) => {
            if (snapshot.status === "deleted") return Effect.void;
            return Effect.fail(deleteFailure);
          }),
          Effect.catchIf(isGone, () => Effect.void),
        ),
      ),
    );
  });

  /** Deletes a sandbox and keeps what its sessions saved: a build's snapshot is the image. */
  const deleteSandboxOnly = (name: string) =>
    scope.pipe(
      Effect.flatMap(({ teamId, projectId }) =>
        Sandboxes.deleteSandbox({ name, projectId, teamId }),
      ),
      Effect.asVoid,
      Effect.catchIf(isGone, () => Effect.void),
    );

  /**
   * Deletes a sandbox and the snapshots its own sessions saved; the snapshot it was created from is
   * a build's, which other sandboxes start from.
   */
  const deleteSandbox = Effect.fnUntraced(function* (name: string) {
    const snapshots = yield* snapshotsOf(name).pipe(
      Effect.catchIf(isGone, () => Effect.succeed([])),
    );
    yield* deleteSandboxOnly(name);
    yield* Effect.forEach(snapshots, (snapshot) => deleteSnapshot(snapshot.id), { discard: true });
  });

  /**
   * Extends a running session so it has at least `atLeast` left. A plan caps a session's whole
   * length, and Vercel refuses an extension past it.
   */
  const keepRunning = Effect.fnUntraced(function* (
    sandbox: Sandboxes.NamedSandbox,
    sessionId: string,
    atLeast: Duration.Duration,
  ) {
    const { teamId } = yield* scope;
    if (sandbox.expiresAt === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const left = sandbox.expiresAt - now;
    if (left >= Duration.toMillis(atLeast)) return;
    yield* Sandboxes.extendSessionTimeout({
      sessionId,
      teamId,
      duration: Math.ceil(Duration.toMillis(Duration.sum(atLeast, LIFETIME_HEADROOM)) - left),
    });
  });

  /** A call distilled's SDK doesn't make as Vercel takes it: its answer, or a failure. */
  const vercelRequest = Effect.fnUntraced(function* (
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const { teamId } = yield* scope;
    const scopedRequest = HttpClientRequest.bearerToken(request, token).pipe(
      HttpClientRequest.setUrlParam("teamId", teamId),
    );
    const response = yield* configuration.httpClient
      .execute(scopedRequest)
      .pipe(
        Effect.mapError(({ message }) => providerFailure(operation, "unavailable", true, message)),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* failureOfStatus(operation, response.status, yield* textOf(operation, response));
    }
    return response;
  });

  /**
   * Stops a session: Vercel answers distilled's stop, which has no body, with 415, and takes an
   * empty JSON one.
   */
  const stopSession = (sessionId: string) =>
    vercelRequest(
      "pause",
      HttpClientRequest.post(`${apiBaseUrl}/v2/sandboxes/sessions/${sessionId}/stop`).pipe(
        HttpClientRequest.bodyText("", "application/json"),
      ),
    ).pipe(Effect.flatMap((response) => textOf("pause", response)));

  /** The last part of a command's output: its log stream, which ends with the command. */
  const outputOf = Effect.fnUntraced(function* (
    sessionId: string,
    commandId: string,
    onOutput?: (outputTail: string) => void,
  ) {
    const response = yield* vercelRequest(
      "exec",
      HttpClientRequest.get(
        `${apiBaseUrl}/v2/sandboxes/sessions/${sessionId}/cmd/${commandId}/logs`,
      ).pipe(HttpClientRequest.setHeader("accept", "application/x-ndjson")),
    );
    return yield* response.stream.pipe(
      Stream.mapError(({ message }) => providerFailure("exec", "unavailable", true, message)),
      Stream.decodeText,
      Stream.splitLines,
      Stream.runFoldEffect(
        () => "",
        (output, line) => {
          const logLine = decodeLogLine(line);
          if (Option.isNone(logLine)) return Effect.succeed(output);
          const { stream, data: logged } = logLine.value;
          if (typeof logged !== "string") {
            return Effect.fail(providerFailure("exec", "unknown", true, logged.message));
          }
          if (stream !== "stdout" && stream !== "stderr") return Effect.succeed(output);
          const outputTail = outputTailOf(output + logged);
          onOutput?.(outputTail);
          return Effect.succeed(outputTail);
        },
      ),
    );
  });

  /** Writes the script to the command's stdin and closes it; a write sent again is skipped. */
  const writeScript = Effect.fnUntraced(function* (
    sessionId: string,
    commandId: string,
    script: string,
  ) {
    const { teamId } = yield* scope;
    const bytes = Buffer.from(script);
    let offset = 0;
    do {
      const end = Math.min(offset + STDIN_CHUNK_BYTES, bytes.length);
      yield* Sandboxes.writeSessionCommandStdin({
        sessionId,
        cmdId: commandId,
        teamId,
        data: bytes.subarray(offset, end).toString("base64"),
        offset,
        close: end === bytes.length,
      });
      offset = end;
    } while (offset < bytes.length);
  });

  /** Waits for the command to end, a request at a time, and answers its exit code. */
  const exitCodeOf = Effect.fnUntraced(function* (sessionId: string, commandId: string) {
    const { teamId } = yield* scope;
    let exitCode: number | null = null;
    while (exitCode === null) {
      const polled = yield* Sandboxes.getSessionCommand({
        sessionId,
        cmdId: commandId,
        teamId,
        wait: true,
      }).pipe(Effect.timeoutOption(COMMAND_WAIT));
      if (Option.isSome(polled)) exitCode = polled.value.command.exitCode;
    }
    return exitCode;
  });

  /**
   * Runs a script in the sandbox's running session and waits for it to end. Its arguments hold only
   * the script's length; the script goes in on stdin. The session is extended to outlast the
   * command first, where the plan allows: the command may end in time all the same.
   */
  const runScript = Effect.fnUntraced(function* (
    name: string,
    script: string,
    timeout: Duration.Duration,
    onOutput?: (outputTail: string) => void,
  ) {
    const { teamId } = yield* scope;
    const { sandbox, session } = yield* getSandbox(name);
    yield* keepRunning(sandbox, session.id, Duration.sum(timeout, Duration.minutes(1))).pipe(
      Effect.ignore,
    );
    const { command } = yield* Sandboxes.runSessionCommand({
      sessionId: session.id,
      teamId,
      command: "bash",
      args: [
        "-c",
        commandRunnerOf(onOutput !== undefined),
        "sbx-exec",
        ...commandArguments(script, timeout),
      ],
      attachStdin: true,
      timeout: Duration.toMillis(
        Duration.min(Duration.sum(timeout, Duration.minutes(1)), LONGEST_COMMAND),
      ),
    });
    return yield* Effect.gen(function* () {
      yield* writeScript(session.id, command.id, script);
      if (onOutput !== undefined) {
        // Only for following along: the output that counts is read once the command ended.
        yield* outputOf(session.id, command.id, onOutput).pipe(Effect.ignore, Effect.forkScoped);
      }
      const exitCode = yield* exitCodeOf(session.id, command.id);
      const outputTail = yield* outputOf(session.id, command.id);
      return { exitCode, outputTail };
    }).pipe(
      Effect.scoped,
      Effect.onError(() =>
        cleanupCommand(
          Sandboxes.killSessionCommand({
            sessionId: session.id,
            cmdId: command.id,
            teamId,
            signal: 9,
          }),
        ),
      ),
    );
  });

  /** The snapshot an earlier attempt at the build saved, which a lost answer left behind. */
  const builtSnapshot = Effect.fnUntraced(function* (buildId: string) {
    for (const buildSandbox of yield* sandboxesNamed(buildNamePrefix(buildId))) {
      const saved = (yield* snapshotsOf(buildSandbox.name)).find(
        (snapshot) => snapshot.status === "created",
      );
      if (saved !== undefined) return Option.some(saved.id);
    }
    return Option.none<string>();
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
      const name = startedSandboxName(sandboxId, operationId);
      const { teamId, projectId } = yield* scope;
      yield* Sandboxes.createSandboxesV4({
        teamId,
        projectId,
        name,
        source: { type: "snapshot", snapshotId: image },
        resources: resourcesOf(size),
        ports: SBX_ROUTED_PORTS,
        timeout: Duration.toMillis(SESSION_LIFETIME),
        persistent: true,
        // A paused sandbox's disk lasts until it is deleted; Vercel keeps only its latest snapshot.
        snapshotExpiration: 0,
        tags: { [SANDBOX_LABEL]: sandboxId },
      }).pipe(
        Effect.catch((createFailure) =>
          getSandbox(name).pipe(
            Effect.asVoid,
            Effect.catchIf(isGone, () => Effect.fail(createFailure)),
          ),
        ),
      );
      return name;
    },
    asProviderCall("create", CREATE_TIMEOUT),
  );

  const pause = Effect.fnUntraced(function* (externalId: string) {
    const { session } = yield* getSandbox(externalId);
    if (session.status !== "running" && session.status !== "pending") return;
    yield* stopSession(session.id);
  }, asProviderCall("pause"));

  const buildImage = Effect.fnUntraced(
    function* ({ buildId, from, steps, size, log }: Parameters<ProviderClient["buildImage"]>[0]) {
      const { teamId, projectId } = yield* scope;
      const built = yield* builtSnapshot(buildId);
      if (Option.isSome(built)) {
        for (const buildSandbox of yield* sandboxesNamed(buildNamePrefix(buildId))) {
          yield* deleteSandboxOnly(buildSandbox.name);
        }
        return ImageBuild.cases.Built.make({ reference: built.value });
      }
      for (const buildSandbox of yield* sandboxesNamed(buildNamePrefix(buildId))) {
        yield* deleteSandbox(buildSandbox.name);
      }
      const buildName = `${buildNamePrefix(buildId)}${Crypto.randomBytes(3).toString("hex")}`;
      const buildSandbox = {
        teamId,
        projectId,
        name: buildName,
        resources: resourcesOf(size),
        timeout: Duration.toMillis(SESSION_LIFETIME),
        persistent: false,
        tags: { [BUILD_LABEL]: buildId },
      };
      if (ImageSource.$is("BuiltImage")(from)) {
        yield* Sandboxes.createSandboxesV4({
          ...buildSandbox,
          source: { type: "snapshot", snapshotId: from.reference },
        });
      } else {
        yield* log(
          `Vercel starts sandboxes from its own images: ${UBUNTU_IMAGE}, not ${from.image}.\n`,
        );
        yield* Sandboxes.createSandboxesV4({ ...buildSandbox, image: UBUNTU_IMAGE });
      }
      yield* log(`Sandbox ${buildName}\n`);
      const stepFailure = yield* replayImageSteps(
        steps,
        (command, cwd, onOutput) =>
          runScript(
            buildName,
            commandScript({ command, cwd }),
            Duration.minutes(BUILD_TIMEOUT_MINUTES),
            onOutput,
          ),
        log,
      );
      if (Option.isSome(stepFailure)) {
        yield* deleteSandbox(buildName).pipe(Effect.ignore);
        return ImageBuild.cases.BuildFailed.make({ message: stepFailure.value });
      }
      yield* log(`▸ snapshotting ${buildName}\n`);
      const { session } = yield* getSandbox(buildName);
      // Taking it stops the session; the snapshot never expires, since sandboxes start from it.
      const { snapshot } = yield* Sandboxes.createSandboxesSessionsBySessionIdSnapshotV2({
        sessionId: session.id,
        teamId,
        expiration: 0,
      });
      if (snapshot.status !== "created") {
        return yield* providerFailure(
          "buildImage",
          "unknown",
          true,
          `Vercel's snapshot ${snapshot.id} of ${buildName} is ${snapshot.status}.`,
        );
      }
      yield* deleteSandboxOnly(buildName);
      return ImageBuild.cases.Built.make({ reference: snapshot.id });
    },
    asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)),
  );

  return {
    providerId: Providers.Vercel,
    create,
    pause,
    buildImage,

    state: (externalId) =>
      getSandbox(externalId).pipe(
        Effect.map(({ session }) => Option.some(SESSION_STATES[session.status])),
        Effect.catchIf(isGone, () => Effect.succeedNone),
        asProviderCall("state"),
      ),

    // A resume of a running sandbox finds its session and starts nothing.
    resume: ({ externalId }) =>
      getSandbox(externalId, true).pipe(Effect.as(externalId), asProviderCall("resume")),

    destroy: (externalId) => deleteSandbox(externalId).pipe(asProviderCall("destroy")),

    destroyLeaks: ({ sandboxId, keep }) =>
      sandboxesNamed(sandboxNamePrefix(sandboxId)).pipe(
        Effect.flatMap((listed) =>
          Effect.forEach(
            listed.filter(
              (sandbox) => sandbox.tags?.[SANDBOX_LABEL] === sandboxId && sandbox.name !== keep,
            ),
            (sandbox) => deleteSandbox(sandbox.name),
            { discard: true },
          ),
        ),
        asProviderCall("destroyLeaks"),
      ),

    labelledSandboxes: sandboxesNamed(undefined).pipe(
      Effect.map((listed) =>
        listed.flatMap((sandbox) => {
          const sandboxId = sandbox.tags?.[SANDBOX_LABEL];
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: sandbox.name }];
        }),
      ),
      asProviderCall("list"),
    ),

    // Finding (or making) the project is the check: a token that can't is refused on save.
    checkKey: scope.pipe(
      Effect.flatMap(({ teamId, projectId }) =>
        Sandboxes.listNamedSandboxes({ project: projectId, teamId, limit: 1 }),
      ),
      Effect.asVoid,
      asProviderCall("checkKey"),
    ),

    // A token that reaches one team needs no choice; one that reaches several lists them.
    accountSettings: {
      detect: teamsOfToken().pipe(
        Effect.map((teams): AccountSettings => {
          const [onlyTeam] = teams;
          if (teams.length !== 1 || onlyTeam === undefined) return {};
          return { team: onlyTeam.id };
        }),
        asProviderCall("detect"),
      ),
      settingChoices: (setting) => {
        if (setting !== "team") return Effect.succeed([]);
        return teamsOfToken().pipe(
          Effect.map((teams) => teams.map((team) => ({ value: team.id, label: team.name }))),
          asProviderCall("settingChoices"),
        );
      },
    },

    exec: ({ externalId, command, cwd, env, timeout }) =>
      runScript(externalId, commandScript({ command, cwd, env }), timeout).pipe(
        asProviderCall("exec", timeout),
      ),

    discardBuild: ({ buildId }) =>
      sandboxesNamed(buildNamePrefix(buildId)).pipe(
        Effect.flatMap((listed) =>
          Effect.forEach(listed, (sandbox) => deleteSandbox(sandbox.name), { discard: true }),
        ),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) => deleteSnapshot(reference).pipe(asProviderCall("deleteImage")),

    // A port is a public route of the sandbox: anyone with its URL reaches it, so it needs no
    // credential. One a preview asks for the first time is added to the sandbox's ports, which
    // replace the list Vercel has.
    portEndpoint: Effect.fnUntraced(function* ({
      externalId,
      port,
    }: Parameters<ProviderClient["portEndpoint"]>[0]) {
      const { teamId, projectId } = yield* scope;
      const { routes } = yield* getSandbox(externalId);
      const listedRoute = routes.find((candidate) => candidate.port === port);
      if (listedRoute !== undefined) {
        return {
          origin: Redacted.make(new URL(listedRoute.url).origin),
          headers: {},
          cookies: {},
        };
      }
      // An update replaces the list, so two ports added at once would drop one: one at a time,
      // each reading the list again.
      const route = yield* portAdditions.withPermit(
        Effect.gen(function* () {
          const { routes: currentRoutes } = yield* getSandbox(externalId);
          const current = currentRoutes.find((candidate) => candidate.port === port);
          if (current !== undefined) return current;
          const updated = yield* Sandboxes.updateSandbox({
            name: externalId,
            projectId,
            teamId,
            ports: [
              ...currentRoutes
                .filter((listed) => listed.system !== true)
                .map((listed) => listed.port),
              port,
            ],
          });
          return updated.routes.find((candidate) => candidate.port === port);
        }),
      );
      if (route === undefined) {
        return yield* providerFailure(
          "portEndpoint",
          "unknown",
          true,
          `Vercel lists no route for port ${port} yet.`,
        );
      }
      return { origin: Redacted.make(new URL(route.url).origin), headers: {}, cookies: {} };
    }, asProviderCall("portEndpoint")),

    isPortClosed: isVercelPortClosed,

    // Previews count toward the session's length; it never resumes a stopped one.
    extendLifetime: Effect.fnUntraced(function* (externalId: string) {
      const { sandbox, session } = yield* getSandbox(externalId);
      if (session.status !== "running") return;
      yield* keepRunning(sandbox, session.id, LIFETIME_LOW);
    }, asProviderCall("extendLifetime")),

    reservedPorts: [],

    webhooks: Option.none(),
  };
};
