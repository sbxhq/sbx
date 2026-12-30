import {
  type ConnectionId,
  letsIn,
  type OrganizationId,
  type SandboxId,
  type SandboxState,
  SandboxStates,
  startWordsOf,
  WEBSOCAT_PORT,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import { Auth } from "../auth/Auth.ts";
import { Connection } from "../connection/Connection.ts";
import type { StoredSandbox } from "../database/schema.ts";
import {
  acceptWebSocket,
  connectWebSocket,
  isWebSocketUpgrade,
  passFrames,
} from "../http/webSockets.ts";
import { SandboxCredential } from "../sandbox/SandboxCredential.ts";
import { Actor, SandboxStore } from "../sandbox/SandboxStore.ts";
import { websocatRequestOf } from "./websocatRequestOf.ts";

const RETRY_AFTER_SECONDS = 3;

const WEBSOCKET_OPEN_TIMEOUT = Duration.seconds(15);

/** How often an open connection checks again that its person may still get in, and its VM. */
const CHECK_INTERVAL = Duration.seconds(30);

/**
 * A check that fails (the database dropped its connection) says nothing about the person, so the
 * connection stays; one that keeps failing closes it after these, as access may have been taken away.
 */
const CHECK_RETRIES = 3;

class CheckFailed extends Schema.TaggedError<CheckFailed>()("CheckFailed", {
  cause: Schema.Defect(),
}) {}

/** An open connection's use is written once per interval, after it. */
const USE_INTERVAL = Duration.minutes(1);

/**
 * The frames a laptop sends in a minute with no one typing: `ssh`'s keepalive every 30 seconds
 * (`ServerAliveInterval 30`). Only more than that is use, so a terminal or an editor left open
 * doesn't keep its sandbox up.
 */
const KEEPALIVE_FRAMES = 2;

/** What the CLI shows while it waits for a sandbox that isn't running yet. */
const WAITING_FOR: { readonly [State in SandboxState]?: string } = {
  [SandboxStates.Creating]: "The sandbox is starting",
  [SandboxStates.Paused]: "Waking the sandbox",
  [SandboxStates.Resuming]: "Waking the sandbox",
  [SandboxStates.Restarting]: "The sandbox is restarting",
  [SandboxStates.Updating]: "The sandbox is updating",
  [SandboxStates.Pausing]: "The sandbox is pausing; sbx wakes it once it has",
};

/** What a connection waits for, with where the start is: SSH opens once its workspace is ready. */
const waitingMessageOf = ({
  state,
  operationId,
  startStep,
  startStepAt,
  startCopiedPercent,
}: StoredSandbox) => {
  const waitingFor = WAITING_FOR[state] ?? "The sandbox isn't running yet";
  // Outside an operation, the step is where an earlier start got.
  if (operationId === null || startStep === null || startStepAt === null) return waitingFor;
  const startWords = startWordsOf({
    step: startStep,
    since: startStepAt,
    copiedPercent: startCopiedPercent,
  });
  return `${waitingFor}: ${startWords}`;
};

/** The sandbox a connection reaches, on the VM it reached: a restart may replace that VM. */
type RelayedSandbox = {
  readonly sandboxId: SandboxId;
  readonly organizationId: OrganizationId;
  readonly connectionId: ConnectionId;
  readonly externalId: string;
};

/** A refusal or a wait, with what the CLI prints. */
const answer = (status: number, message: string) => {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (status === 503) headers["retry-after"] = `${RETRY_AFTER_SECONDS}`;
  return HttpServerResponse.jsonUnsafe({ message }, { status, headers });
};

/**
 * `ssh` into a sandbox through sbx: checks who connects, wakes a paused sandbox, and passes the
 * connection's frames to websocat in the VM, which hands them to sshd. A connection counts as
 * use, and it closes when its person loses access or the sandbox stops running on its VM.
 */
export class SshRelay extends Context.Service<SshRelay>()("@sbx/server/ssh/SshRelay", {
  make: Effect.gen(function* () {
    const auth = yield* Auth;
    const sandboxStore = yield* SandboxStore;
    const connection = yield* Connection;
    const sandboxCredential = yield* SandboxCredential;

    /** websocat's WebSocket in the VM, through the provider's endpoint for its port. */
    const openUpstream = Effect.fnUntraced(function* (relayedSandbox: RelayedSandbox) {
      const providerClient = yield* connection.clientFor(relayedSandbox.connectionId);
      const portEndpoint = yield* providerClient.portEndpoint({
        externalId: relayedSandbox.externalId,
        port: WEBSOCAT_PORT,
      });
      const guardToken = sandboxCredential.guardTokenOf(relayedSandbox.sandboxId);
      const { url, headers } = websocatRequestOf(portEndpoint, guardToken);
      // websocat accepts only the guard token's path.
      const upstream = yield* connectWebSocket(new URL(Redacted.value(guardToken), url).href, {
        headers,
        openTimeout: WEBSOCKET_OPEN_TIMEOUT,
      });
      const upstreamReader = yield* upstream.socket.reader;
      const upstreamWriter = yield* upstream.socket.writer;
      return { upstreamReader, upstreamWriter };
    });

    /** Why an open connection closes now, if it does. */
    const closeEventOf = Effect.fnUntraced(function* (
      httpServerRequest: HttpServerRequest.HttpServerRequest,
      relayedSandbox: RelayedSandbox,
    ) {
      const noAccess = new Socket.CloseEvent(1008, "You no longer have access to this sandbox.");
      const userId = yield* auth.personOf(new Headers(httpServerRequest.headers));
      if (
        Option.isNone(userId) ||
        !(yield* auth.isMember(userId.value, relayedSandbox.organizationId))
      ) {
        return noAccess;
      }
      const storedSandbox = yield* sandboxStore
        .findOne(relayedSandbox.sandboxId)
        .pipe(Effect.option);
      if (Option.isSome(storedSandbox) && !letsIn(storedSandbox.value, userId.value)) {
        return noAccess;
      }
      if (
        Option.isNone(storedSandbox) ||
        storedSandbox.value.externalId !== relayedSandbox.externalId ||
        storedSandbox.value.state === SandboxStates.Pausing ||
        storedSandbox.value.state === SandboxStates.Paused ||
        storedSandbox.value.state === SandboxStates.Deleting
      ) {
        return new Socket.CloseEvent(
          1001,
          "The sandbox stopped running; connect again to wake it.",
        );
      }
      return null;
    });

    /**
     * Opens websocat's WebSocket first, so a VM whose websocat isn't up yet is answered 503 and
     * the CLI tries again; then accepts the client's and passes binary frames both ways, never
     * reading them.
     */
    const relay = Effect.fnUntraced(function* (
      httpServerRequest: HttpServerRequest.HttpServerRequest,
      relayedSandbox: RelayedSandbox,
    ) {
      const upstream = yield* openUpstream(relayedSandbox).pipe(
        Effect.tapError((cause) => Effect.logWarning("SSH didn't reach its sandbox", cause)),
        Effect.option,
      );
      if (Option.isNone(upstream)) return answer(503, "SSH in the sandbox isn't answering yet");
      const { upstreamReader, upstreamWriter } = upstream.value;
      const clientSocket = yield* acceptWebSocket();
      const clientReader = yield* clientSocket.reader.pipe(Effect.orDie);
      const clientWriter = yield* clientSocket.writer;
      const { sandboxId } = relayedSandbox;
      yield* sandboxStore.markActive(sandboxId);

      // Only what the laptop sends counts: a build's log streaming back is no one's use.
      const sentFrames = yield* Ref.make(0);
      const countedReader: Socket.Reader = {
        pull: clientReader.pull.pipe(
          Effect.tap((frames) => Ref.update(sentFrames, (count) => count + frames.length)),
        ),
        upgrade: clientReader.upgrade,
      };
      const markUse = Ref.getAndSet(sentFrames, 0).pipe(
        Effect.flatMap((frameCount) => {
          if (frameCount <= KEEPALIVE_FRAMES) return Effect.void;
          return sandboxStore.markActive(sandboxId);
        }),
        Effect.catchDefect((defect) =>
          Effect.logWarning("An SSH connection's use wasn't recorded", { sandboxId, defect }),
        ),
        Effect.delay(USE_INTERVAL),
        Effect.forever,
      );
      const check = closeEventOf(httpServerRequest, relayedSandbox).pipe(
        Effect.catchDefect((cause) => Effect.fail(new CheckFailed({ cause }))),
        Effect.tapError(({ cause }) =>
          Effect.logWarning("An SSH connection's access wasn't checked", { sandboxId, cause }),
        ),
      );
      const refusal = check.pipe(
        Effect.delay(CHECK_INTERVAL),
        Effect.retry(Schedule.recurs(CHECK_RETRIES)),
        Effect.catchTag("CheckFailed", () =>
          Effect.succeed(
            new Socket.CloseEvent(1011, "sbx couldn't check your access; connect again."),
          ),
        ),
        Effect.repeat({ until: (closeEvent) => closeEvent !== null }),
      );
      // The provider's close isn't passed on: the laptop hears why from sbx instead, below.
      const toClient = upstreamReader.pull.pipe(
        Effect.flatMap((frames) => clientWriter.writeAll(frames)),
        Effect.forever,
        Effect.ignore,
      );
      const refused = yield* Effect.raceAllFirst([
        toClient.pipe(Effect.as(null)),
        passFrames(countedReader, upstreamWriter).pipe(Effect.as(null)),
        markUse,
        refusal,
      ]);
      // A pause ends the provider's WebSocket first, and the laptop's stays open until it is closed:
      // `sbx ssh` prints the reason. A laptop that closed its own takes no notice.
      let closeEvent = refused ?? (yield* check.pipe(Effect.orElseSucceed(() => null)));
      closeEvent ??= new Socket.CloseEvent(1011, "SSH in the sandbox closed the connection.");
      yield* clientWriter.write(closeEvent).pipe(Effect.ignore);
      return HttpServerResponse.empty();
    }, Effect.scoped);

    /**
     * `GET /api/sandboxes/:sandboxId/ssh`. Without an upgrade it only answers whether a
     * connection would open now: 204, or why not, with what the CLI prints while it waits.
     */
    const connect = Effect.fn("SshRelay.connect")(function* (
      httpServerRequest: HttpServerRequest.HttpServerRequest,
      sandboxId: SandboxId,
    ) {
      const userId = yield* auth.personOf(new Headers(httpServerRequest.headers));
      if (Option.isNone(userId)) return answer(401, "Sign in first: sbx login <server URL>");
      const storedSandbox = yield* sandboxStore.findOne(sandboxId).pipe(Effect.option);
      if (Option.isNone(storedSandbox) || storedSandbox.value.state === SandboxStates.Deleting) {
        return answer(404, "There is no such sandbox");
      }
      const { organizationId, connectionId, state, externalId } = storedSandbox.value;
      if (!(yield* auth.isMember(userId.value, organizationId))) {
        return answer(403, "Only members of the sandbox's organization get into it");
      }
      if (!letsIn(storedSandbox.value, userId.value)) {
        return answer(
          403,
          "Only its creator gets into this sandbox; start one of your own on its branch",
        );
      }
      const readiness = yield* Effect.result(
        sandboxStore.ensure({
          organizationId,
          sandboxId,
          state,
          stateDetail: storedSandbox.value.stateDetail,
          revision: storedSandbox.value.revision,
          goal: "running",
          actor: Actor.Person({ userId: userId.value }),
        }),
      );
      if (Result.isFailure(readiness)) return answer(402, readiness.failure.message);
      if (readiness.success.status === "failed") {
        return answer(409, `${readiness.success.message}\n\nRestart the sandbox to get in.`);
      }
      if (readiness.success.status !== "ready" || externalId === null) {
        return answer(503, waitingMessageOf(storedSandbox.value));
      }
      if (!isWebSocketUpgrade(httpServerRequest)) return HttpServerResponse.empty({ status: 204 });
      return yield* relay(httpServerRequest, {
        sandboxId,
        organizationId,
        connectionId,
        externalId,
      });
    });

    return { connect };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(Connection.layer),
    Layer.provide(SandboxCredential.layer),
    Layer.provide(Auth.layer),
  );
}
