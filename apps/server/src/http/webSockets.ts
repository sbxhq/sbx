import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

export const isWebSocketUpgrade = (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
  httpServerRequest.headers.upgrade?.toLowerCase() === "websocket";

/** A WebSocket close code that can't be sent, only received, is passed on as a normal close. */
const isReservedCloseCode = Schema.is(Schema.Literals([1005, 1006, 1015]));

const closeEventOf = (socketError: Socket.SocketError) => {
  if (!(socketError.reason instanceof Socket.SocketCloseError)) {
    return new Socket.CloseEvent(1011, "The other side failed");
  }
  let { code } = socketError.reason;
  if (isReservedCloseCode(code)) code = 1000;
  return new Socket.CloseEvent(code, socketError.reason.closeReason);
};

/**
 * Passes frames on until the reading side closes, then closes the other side the same way; ends
 * without a word when the writing side fails, which the reader of that side hears about.
 */
export const passFrames = (reader: Socket.Reader, writer: Socket.Writer) =>
  reader.pull.pipe(
    Effect.tapError((socketError) => writer.write(closeEventOf(socketError)).pipe(Effect.ignore)),
    Effect.flatMap((frames) => writer.writeAll(frames)),
    Effect.forever,
    Effect.ignore,
  );

/**
 * WebSockets on Workers, as the runtime hands them to a request: `accept` answers the request
 * with the client's end of a new pair (101, with the subprotocol chosen) and returns the server's,
 * and `connect` opens one to another host through `fetch`'s upgrade, which takes headers where
 * `new WebSocket` takes none.
 */
export type WebSocketUpgrades = {
  readonly accept: (protocol: string | null) => Socket.WebSocketLike;
  readonly connect: (
    url: string,
    headers: Readonly<Record<string, string>>,
  ) => Promise<{ readonly webSocket: Socket.WebSocketLike; readonly protocol: string | null }>;
};

/** The current request's WebSockets; none outside a request, where there is nothing to upgrade. */
export const WorkerWebSockets = Context.Reference<WebSocketUpgrades | null>(
  "@sbx/server/http/WorkerWebSockets",
  { defaultValue: () => null },
);

const webSocketUpgrades = Effect.service(WorkerWebSockets).pipe(
  Effect.filterOrElse(
    (upgrades) => upgrades !== null,
    () => Effect.die("A WebSocket was opened outside a request."),
  ),
);

const closeQuietly = (webSocket: Socket.WebSocketLike) =>
  Effect.sync(() => {
    if (webSocket.readyState < 2) webSocket.close(1000);
  });

/** The client's WebSocket: the request is answered with its upgrade when its reader opens. */
export const acceptWebSocket = (protocol: string | null = null) =>
  Effect.map(webSocketUpgrades, (upgrades) =>
    Socket.fromWebSocket(
      Effect.acquireRelease(
        Effect.sync(() => upgrades.accept(protocol)),
        closeQuietly,
      ),
    ),
  ).pipe(Effect.flatten);

/** A WebSocket to `url`, opened with `headers`, and the subprotocol the other side chose. */
export const connectWebSocket = Effect.fnUntraced(function* (
  url: string,
  options: {
    readonly headers: Readonly<Record<string, string>>;
    readonly openTimeout: Duration.Input;
  },
) {
  const upgrades = yield* webSocketUpgrades;
  const connected = yield* Effect.tryPromise({
    try: () => upgrades.connect(url, options.headers),
    catch: (cause) =>
      new Socket.SocketError({
        reason: new Socket.SocketOpenError({ kind: "Unknown", cause }),
      }),
  }).pipe(
    Effect.timeout(options.openTimeout),
    Effect.catchTag("TimeoutError", (cause) =>
      Effect.fail(
        new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Timeout", cause }) }),
      ),
    ),
  );
  const socket = yield* Socket.fromWebSocket(
    Effect.acquireRelease(Effect.succeed(connected.webSocket), closeQuietly),
  );
  return { socket, protocol: connected.protocol };
});
