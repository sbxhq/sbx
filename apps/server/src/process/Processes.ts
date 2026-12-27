import {
  type ConnectionId,
  letsIn,
  type OrganizationId,
  PROBE_PROCESS,
  PROCESS_API_PORT,
  ProcessesNotYours,
  ProcessesUnavailable,
  type SandboxId,
  SandboxNotFound,
  SandboxProcess,
  SandboxStates,
  UserId,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import { Auth } from "../auth/Auth.ts";
import { Connection } from "../connection/Connection.ts";
import { acceptWebSocket, connectWebSocket, passFrames } from "../http/webSockets.ts";
import { SandboxCredential } from "../sandbox/SandboxCredential.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { websocatRequestOf } from "../ssh/websocatRequestOf.ts";

const READ_TIMEOUT = Duration.seconds(15);

/** How often an open log checks again that its person may still read it, and its VM. */
const CHECK_INTERVAL = Duration.seconds(30);

/** What process-compose answers for `GET /processes`, the fields sbx shows. */
const ProcessStates = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      restarts: Schema.Int,
      exit_code: Schema.Int,
      process_start_time: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

/** A sandbox whose processes may be read now, on the VM they run on. */
type ReadableSandbox = {
  readonly sandboxId: SandboxId;
  readonly connectionId: ConnectionId;
  readonly externalId: string;
};

const notRunning = () =>
  new ProcessesUnavailable({
    message: "Sandbox isn't running.",
  });

const notAnswering = () =>
  new ProcessesUnavailable({
    message: "No processes found.",
  });

/**
 * A sandbox's processes and their logs, read from process-compose in the VM through websocat's
 * bridge to its socket (`PROCESS_API_PORT`), at the provider's endpoint for that port, as the SSH
 * relay reaches its websocat. Only whom the sandbox lets in reads them (`letsIn`), since a log
 * shows what its creator signed in to; reading them is nobody's use and wakes nothing.
 */
export class Processes extends Context.Service<Processes>()("@sbx/server/process/Processes", {
  make: Effect.gen(function* () {
    const auth = yield* Auth;
    const sandboxStore = yield* SandboxStore;
    const connection = yield* Connection;
    const sandboxCredential = yield* SandboxCredential;
    const httpClient = yield* HttpClient.HttpClient;

    /**
     * The sandbox, when it runs and the person may read its processes. Without an organization (a
     * WebSocket, which has no API middleware) the person must be a member of the sandbox's.
     */
    const readable = Effect.fnUntraced(function* (
      sandboxId: SandboxId,
      userId: UserId,
      organizationId?: OrganizationId,
    ) {
      const storedSandbox = yield* sandboxStore.findOne(sandboxId, organizationId);
      if (
        organizationId === undefined &&
        !(yield* auth.isMember(userId, storedSandbox.organizationId))
      ) {
        return yield* new SandboxNotFound({ message: "There is no such sandbox." });
      }
      if (!letsIn(storedSandbox, userId)) {
        return yield* new ProcessesNotYours({
          message: "Only the creator can see these logs.",
        });
      }
      const { state, externalId, connectionId } = storedSandbox;
      if (state !== SandboxStates.Running || externalId === null) return yield* notRunning();
      const readableSandbox: ReadableSandbox = {
        sandboxId,
        connectionId,
        externalId,
      };
      return readableSandbox;
    });

    const bridgeRequestOf = Effect.fnUntraced(function* (readableSandbox: ReadableSandbox) {
      const providerClient = yield* connection.clientFor(readableSandbox.connectionId);
      const portEndpoint = yield* providerClient.portEndpoint({
        externalId: readableSandbox.externalId,
        port: PROCESS_API_PORT,
      });
      return {
        origin: Redacted.value(portEndpoint.origin).replace(/\/$/u, ""),
        ...websocatRequestOf(
          portEndpoint,
          sandboxCredential.guardTokenOf(readableSandbox.sandboxId),
        ),
      };
    }, Effect.mapError(notAnswering));

    const list = Effect.fn("Processes.list")(function* (
      sandboxId: SandboxId,
      organizationId: OrganizationId,
      userId: UserId,
    ) {
      const readableSandbox = yield* readable(sandboxId, userId, organizationId);
      const { origin, headers } = yield* bridgeRequestOf(readableSandbox);
      const processStates = yield* httpClient
        .execute(HttpClientRequest.get(`${origin}/processes`, { headers }))
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ProcessStates)),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.timeout(READ_TIMEOUT),
          Effect.tapError((cause) =>
            Effect.logInfo("The sandbox's processes didn't answer", cause),
          ),
          Effect.mapError(notAnswering),
          Effect.scoped,
        );
      return processStates.data
        .filter((processState) => processState.name !== PROBE_PROCESS)
        .map((processState) =>
          SandboxProcess.make({
            name: processState.name,
            status: processState.status,
            restarts: processState.restarts,
            exitCode: processState.exit_code,
            startedAt: startedAtOf(processState.process_start_time),
          }),
        );
    });

    /** Whether the log should close now: its person lost access, or the VM stopped running. */
    const stillReadable = (readableSandbox: ReadableSandbox, userId: UserId) =>
      readable(readableSandbox.sandboxId, userId).pipe(
        Effect.map(({ externalId }) => externalId === readableSandbox.externalId),
        Effect.orElseSucceed(() => false),
      );

    /**
     * `GET /api/sandboxes/:sandboxId/processes/:name/logs?tail=<lines>`: the log's last lines, then
     * each new one, as process-compose sends them (`ProcessLogMessage`, one per frame). A refusal is
     * answered before the upgrade, with the API's error as JSON.
     */
    const streamLog = Effect.fn("Processes.streamLog")(
      function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        sandboxId: SandboxId,
        processName: string,
        tail: number,
      ) {
        const person = yield* auth.personOf(new Headers(httpServerRequest.headers));
        if (Option.isNone(person)) {
          return HttpServerResponse.jsonUnsafe({ message: "Sign in first." }, { status: 401 });
        }
        const userId = person.value;
        const readableSandbox = yield* readable(sandboxId, userId);
        const { url, headers } = yield* bridgeRequestOf(readableSandbox);
        const query = new URLSearchParams({
          name: processName,
          offset: String(tail),
          follow: "true",
        });
        const upstream = yield* connectWebSocket(
          `${url.replace(/\/$/u, "")}/process/logs/ws?${query.toString()}`,
          {
            headers,
            openTimeout: READ_TIMEOUT,
          },
        ).pipe(Effect.mapError(notAnswering));
        const upstreamReader = yield* upstream.socket.reader;
        const upstreamWriter = yield* upstream.socket.writer;
        const clientSocket = yield* acceptWebSocket();
        const clientReader = yield* clientSocket.reader.pipe(Effect.orDie);
        const clientWriter = yield* clientSocket.writer;
        const lostAccess = stillReadable(readableSandbox, userId).pipe(
          Effect.delay(CHECK_INTERVAL),
          Effect.repeat({ until: (readableNow) => !readableNow }),
        );
        yield* Effect.raceAllFirst([
          passFrames(upstreamReader, clientWriter),
          passFrames(clientReader, upstreamWriter),
          lostAccess,
        ]);
        yield* clientWriter
          .write(new Socket.CloseEvent(1001, "The log stopped."))
          .pipe(Effect.ignore);
        return HttpServerResponse.empty();
      },
      Effect.scoped,
      Effect.catchTags({
        SandboxNotFound: (error) => Effect.succeed(errorResponse(error, 404)),
        ProcessesNotYours: (error) => Effect.succeed(errorResponse(error, 403)),
        ProcessesUnavailable: (error) => Effect.succeed(errorResponse(error, 409)),
      }),
    );

    return { list, streamLog };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(Connection.layer),
    Layer.provide(SandboxCredential.layer),
    Layer.provide(Auth.layer),
    Layer.provide(FetchHttpClient.layer),
  );
}

const errorResponse = (
  error: { readonly _tag: string; readonly message: string },
  status: number,
) =>
  HttpServerResponse.jsonUnsafe(
    // oxlint-disable-next-line sbx/no-hand-written-tags -- the body a route outside HttpApi answers, in the shape HttpApi gives a tagged error
    { _tag: error._tag, message: error.message },
    { status },
  );

const startedAtOf = (processStartTime: string | null | undefined) => {
  if (processStartTime === null || processStartTime === undefined) return null;
  const startedAt = new Date(processStartTime);
  // Go's zero time, for a process that never started.
  if (Number.isNaN(startedAt.getTime()) || startedAt.getUTCFullYear() < 2000) return null;
  return startedAt;
};
