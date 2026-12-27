/**
 * This oracle owns what passes through a preview's WebSocket once both ends are open:
 * `PreviewProxy.forwardWebSocket` (`apps/server/src/preview/PreviewProxy.ts`) and the frame passing
 * it shares with the SSH relay (`apps/server/src/http/webSockets.ts`).
 *
 * ```ts
 * forwardWebSocket(upgrade asking for "vite-hmr"), the app chooses "vite-hmr"
 *   // → the client's WebSocket is accepted with "vite-hmr"
 * the client sends "ping" (text), the app sends 0x01 (binary) and closes with 4000 "bye"
 *   // → the app gets "ping" as text, the client gets 0x01 as binary, then a close 4000 "bye"
 * the app's connection drops (1006, which no one can send)   // → the client is closed with 1000
 * ```
 *
 * A dev server's hot reload is a WebSocket: its frames must arrive whole, in order and of the same
 * kind, and when one side goes the other must hear why, or the page's client never reconnects.
 * Who closes first decides who sbx closes: the app's close reaches the client, the client's
 * reaches the app, with the same code and reason. RFC 6455 §7.4.1 reserves 1005, 1006 and 1015 for
 * a receiver, and a WebSocket refuses to send them, so sbx passes those on as a normal close.
 *
 * The model is the frames each side sent, the subprotocol the app chose, and the close the other
 * side owes, computed from the history alone. The driver gives `forwardWebSocket` a fake endpoint
 * that accepts at once and a fake client, each a WebSocket that refuses to send after it is
 * closed or to send a reserved code, as a Worker's does; it delivers the client's frames, then the
 * app's, then the closer's close, a few timer turns apart, and records what each fake was sent and
 * how sbx closed it. Histories vary the frames each way (text and binary, empty ones too), who
 * closes, the code and reason, and the app's subprotocol.
 *
 * Limits: frames sent after a close are not generated. Backpressure and large frames are not
 * driven: the fakes take every frame at once. A WebSocket's ping and pong are the runtime's own
 * and never reach sbx.
 */
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Socket from "effect/socket/Socket";
import * as fc from "fast-check";
import { expect, vi } from "vitest";

import { loadedOrCrash } from "./loadedOrCrash.ts";

const PREVIEW_ORIGIN = "https://web-01kd6h8w3nf2t4m5q7r9s0v1x2.preview.test";
const ENDPOINT_ORIGIN = "https://3000-vm7.provider.test";
/** RFC 6455 §7.4.1: a receiver's codes, which `close()` refuses to send. */
const RESERVED_CODES = new Set([1005, 1006, 1015]);

const frame = fc.record({
  kind: fc.constantFrom("text", "binary"),
  content: fc.constantFrom("ping", '{"type":"update"}', "", "ü"),
});
type FrameSpec = typeof frame extends fc.Arbitrary<infer Spec> ? Spec : never;

const webSocketHistories = fc.record({
  appProtocol: fc.constantFrom(null, "vite-hmr"),
  clientFrames: fc.array(frame, { maxLength: 4 }),
  appFrames: fc.array(frame, { maxLength: 4 }),
  closer: fc.constantFrom("app", "client"),
  code: fc.constantFrom(1000, 1001, 1005, 1006, 1011, 1015, 4000),
  reason: fc.constantFrom("", "bye"),
});
type WebSocketHistory =
  typeof webSocketHistories extends fc.Arbitrary<infer History> ? History : never;

// ---------------------------------------------------------------------------------------------
// The model: what each side owes, from the history alone.

/** A frame as either side sees it: text as text, binary as its bytes. */
type FrameSeen = {
  readonly text?: string;
  readonly bytes?: ReadonlyArray<number>;
};

const frameSeenOf = (frameSpec: FrameSpec): FrameSeen => {
  if (frameSpec.kind === "text") return { text: frameSpec.content };
  return { bytes: [...new TextEncoder().encode(frameSpec.content)] };
};

type CloseSeen = {
  readonly code: number;
  readonly reason: string;
};

type Expected = {
  readonly frames: {
    readonly acceptedWith: string | null;
    readonly toApp: ReadonlyArray<FrameSeen>;
    readonly toClient: ReadonlyArray<FrameSeen>;
    readonly appClosedBySbx: CloseSeen | null;
    readonly clientClosedBySbx: CloseSeen | null;
    readonly outcome: null;
  };
  readonly states: ReadonlyArray<string>;
};

const model = (webSocketHistory: WebSocketHistory): Expected => {
  const states = new Set<string>();
  states.add(`the ${webSocketHistory.closer} closes`);
  let code = webSocketHistory.code;
  if (RESERVED_CODES.has(code)) {
    states.add("a close code that can't be sent");
    code = 1000;
  }
  const frames = [...webSocketHistory.clientFrames, ...webSocketHistory.appFrames];
  if (frames.some((frameSpec) => frameSpec.kind === "binary")) states.add("binary frames");
  if (webSocketHistory.clientFrames.length > 0 && webSocketHistory.appFrames.length > 0)
    states.add("frames both ways");
  if (webSocketHistory.appProtocol !== null) states.add("the app chooses a subprotocol");
  const close = { code, reason: webSocketHistory.reason };
  let appClosedBySbx: CloseSeen | null = null;
  let clientClosedBySbx: CloseSeen | null = null;
  if (webSocketHistory.closer === "app") clientClosedBySbx = close;
  else appClosedBySbx = close;
  return {
    frames: {
      acceptedWith: webSocketHistory.appProtocol,
      toApp: webSocketHistory.clientFrames.map(frameSeenOf),
      toClient: webSocketHistory.appFrames.map(frameSeenOf),
      appClosedBySbx,
      clientClosedBySbx,
      outcome: null,
    },
    states: [...states],
  };
};

// ---------------------------------------------------------------------------------------------
// The driver: the real proxy between two fake WebSockets.

type Listener = (event: Socket.WebSocketEvent) => void;

/** A Worker's WebSocket, as far as sbx uses it: it refuses what a real one refuses. */
class FakeWebSocket implements Socket.WebSocketLike {
  readyState = 1;
  readonly sent: Array<FrameSeen> = [];
  closedBySbx: CloseSeen | null = null;
  readonly #listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener) {
    const listeners = this.#listeners.get(type) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener) {
    this.#listeners.get(type)?.delete(listener);
  }

  send(message: string | Uint8Array<ArrayBuffer>) {
    if (this.readyState !== 1) throw new Error("InvalidStateError: the WebSocket is closed");
    if (typeof message === "string") this.sent.push({ text: message });
    else this.sent.push({ bytes: [...message] });
  }

  close(code = 1000, reason = "") {
    if (RESERVED_CODES.has(code)) throw new Error(`InvalidAccessError: ${code} can't be sent`);
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.closedBySbx = { code, reason };
    setTimeout(() => this.#dispatch("close", { code, reason }), 0);
  }

  /** The other end sends a frame: text as a string, binary as an ArrayBuffer. */
  receive(frameSpec: FrameSpec) {
    if (frameSpec.kind === "text") {
      this.#dispatch("message", { data: frameSpec.content });
      return;
    }
    this.#dispatch("message", { data: new TextEncoder().encode(frameSpec.content).buffer });
  }

  /** The other end closes. */
  closedByPeer(code: number, reason: string) {
    this.readyState = 3;
    this.#dispatch("close", { code, reason });
  }

  #dispatch(type: string, event: Socket.WebSocketEvent) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

const timerTurn = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 1);
  });

/** Long enough for the proxy's fibers to pass what arrived: four timer turns, one after another. */
const settle = async () => {
  await timerTurn();
  await timerTurn();
  await timerTurn();
  await timerTurn();
};

const HANG_DEADLINE = Duration.seconds(2);

const PortUnreachableShape = Schema.is(
  Schema.TaggedStruct("PortUnreachable", { message: Schema.String }),
);

const outcomeOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return null;
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isSome(error) && PortUnreachableShape(error.value))
    return { failed: error.value._tag };
  return { crashed: String(exit.cause) };
};

/** The subprotocol the client's WebSocket was accepted with; null is a choice of none. */
const acceptedWithOf = (accepted: ReadonlyArray<string | null>) => {
  if (accepted.length === 0) return "never accepted";
  return accepted[0];
};

const driver = async (
  webSocketHistory: WebSocketHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const loaded = await loadedOrCrash(async () => ({
    previewProxy: await import("@sbx/server/preview/PreviewProxy"),
    webSockets: await import("@sbx/server/http/webSockets"),
  }));
  if ("crashed" in loaded) {
    observe("frames", loaded);
    return;
  }
  const { ForwardedRequest, PreviewProxy } = loaded.modules.previewProxy;
  const { WorkerWebSockets } = loaded.modules.webSockets;
  const app = new FakeWebSocket();
  const client = new FakeWebSocket();
  const accepted: Array<string | null> = [];
  const webSocketUpgrades = {
    accept: (protocol: string | null) => {
      accepted.push(protocol);
      return client;
    },
    connect: async () => ({ webSocket: app, protocol: webSocketHistory.appProtocol }),
  };
  const made = await loadedOrCrash(async () =>
    ForwardedRequest.make({
      portEndpoint: {
        origin: Redacted.make(ENDPOINT_ORIGIN),
        headers: {},
        cookies: {},
      },
      port: 3000,
      previewOrigin: PREVIEW_ORIGIN,
      ownCookies: [],
      ownHeaders: [],
    }),
  );
  if ("crashed" in made) {
    observe("frames", made);
    return;
  }
  const upgradeRequest = HttpServerRequest.fromWeb(
    new Request(`${PREVIEW_ORIGIN}/hmr`, {
      headers: {
        upgrade: "websocket",
        connection: "Upgrade",
        "sec-websocket-protocol": "vite-hmr",
      },
    }),
  );
  const forwarded = Effect.runPromiseExit(
    Effect.flatMap(PreviewProxy, (previewProxy) =>
      previewProxy.forwardWebSocket(upgradeRequest, made.modules),
    ).pipe(
      Effect.provideService(WorkerWebSockets, webSocketUpgrades),
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the driver is this program's entry point
      Effect.provide(PreviewProxy.layer),
      Effect.timeout(HANG_DEADLINE),
    ),
  );
  await settle();
  for (const frameSpec of webSocketHistory.clientFrames) client.receive(frameSpec);
  await settle();
  for (const frameSpec of webSocketHistory.appFrames) app.receive(frameSpec);
  await settle();
  if (webSocketHistory.closer === "app")
    app.closedByPeer(webSocketHistory.code, webSocketHistory.reason);
  else client.closedByPeer(webSocketHistory.code, webSocketHistory.reason);
  const exit = await forwarded;
  observe("frames", {
    acceptedWith: acceptedWithOf(accepted),
    toApp: app.sent,
    toClient: client.sent,
    appClosedBySbx: app.closedBySbx,
    clientClosedBySbx: client.closedBySbx,
    outcome: outcomeOf(exit),
  });
};

/**
 * Production loads again in each test, so its module-level values are reached by every test, as
 * in the proxy's oracle.
 */
let loadedFor: string | undefined;
const freshDriver: typeof driver = (webSocketHistory, observe) => {
  const { currentTestName } = expect.getState();
  if (currentTestName !== loadedFor) {
    loadedFor = currentTestName;
    vi.resetModules();
  }
  return driver(webSocketHistory, observe);
};

// ---------------------------------------------------------------------------------------------
// The check, and the histories that reach each edge.

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const changeFrames = (
  trace: ReadonlyArray<Observation>,
  rewriteValue: (value: Record<string, unknown>) => Record<string, unknown>,
) =>
  trace.map((observation) => {
    const { value } = observation;
    if (observation.checkpoint !== "frames" || typeof value !== "object" || value === null)
      return observation;
    return { ...observation, value: rewriteValue({ ...value }) };
  });

const constructed = [
  {
    name: "a dev server's hot reload, closed by the app",
    enters: [
      "the app closes",
      "binary frames",
      "frames both ways",
      "the app chooses a subprotocol",
    ],
    build: (generatedWebSocketHistory: WebSocketHistory): WebSocketHistory => ({
      ...generatedWebSocketHistory,
      appProtocol: "vite-hmr",
      clientFrames: [{ kind: "text", content: "ping" }],
      appFrames: [
        { kind: "text", content: '{"type":"update"}' },
        { kind: "binary", content: "ü" },
      ],
      closer: "app",
      code: 4000,
      reason: "bye",
    }),
  },
  {
    name: "the client leaves",
    enters: ["the client closes"],
    build: (generatedWebSocketHistory: WebSocketHistory): WebSocketHistory => ({
      ...generatedWebSocketHistory,
      closer: "client",
      code: 1001,
      reason: "",
    }),
  },
  {
    name: "the app's connection drops",
    enters: ["the app closes", "a close code that can't be sent"],
    build: (generatedWebSocketHistory: WebSocketHistory): WebSocketHistory => ({
      ...generatedWebSocketHistory,
      closer: "app",
      code: 1006,
    }),
  },
  {
    name: "the client closes with no status",
    enters: ["the client closes", "a close code that can't be sent"],
    build: (generatedWebSocketHistory: WebSocketHistory): WebSocketHistory => ({
      ...generatedWebSocketHistory,
      closer: "client",
      code: 1005,
    }),
  },
];

oracleProperty({
  id: "preview/websocket-frames",
  owns: ["apps/server/src/preview/PreviewProxy.ts", "apps/server/src/http/webSockets.ts"],
  law: {
    statement:
      "For every WebSocket the endpoint accepts, the client's is accepted with the subprotocol the app chose; every frame either side sends reaches the other whole, in order and of the same kind, text or binary; and when one side closes, sbx closes the other with the same code and reason, a code no one can send (1005, 1006, 1015) as 1000, and closes nothing twice.",
    authority:
      'docs/design.md, "Previews" (WebSockets are carried end to end, text frames as text and with the subprotocol the client asked for); webSockets.ts\'s passFrames ("Passes frames on until the reading side closes, then closes the other side the same way") and closeEventOf ("A WebSocket close code that can\'t be sent, only received, is passed on as a normal close"); PreviewProxy.ts\'s forwardWebSocket ("then accepts the client\'s and passes every frame, text or binary, and the close"); RFC 6455 §5.6 (text and binary frames), §7.4.1 (reserved codes are never sent), §11.3.4 (the server chooses one subprotocol).',
    limits:
      "Frames after a close, backpressure and large frames are not generated. The timing between the two directions is fixed: the client's frames arrive first, then the app's, then the close.",
  },
  histories: {
    arbitrary: webSocketHistories,
    states: [
      "the app closes",
      "the client closes",
      "a close code that can't be sent",
      "binary frames",
      "frames both ways",
      "the app chooses a subprotocol",
    ],
    runs: 60,
    fixedSeeds: [1],
    constructed,
  },
  model: (webSocketHistory) => model(webSocketHistory),
  reached: (_webSocketHistory, _trace, expected) => expected.states,
  driver: freshDriver,
  check: (_webSocketHistory, observations, expected) =>
    differs("frames", "WebSocket frames", observed(observations, "frames"), expected.frames) ??
    pass,
  calibrations: [
    {
      name: "a binary frame passed as text",
      law: "WebSocket frames",
      history: { constructed: "a dev server's hot reload, closed by the app" },
      corrupt: (trace) =>
        changeFrames(trace, (frames) => ({
          ...frames,
          toClient: [{ text: '{"type":"update"}' }, { text: "ü" }],
        })),
    },
    {
      name: "a dropped connection passed on as it was received",
      law: "WebSocket frames",
      history: { constructed: "the app's connection drops" },
      corrupt: (trace) =>
        changeFrames(trace, (frames) => ({
          ...frames,
          clientClosedBySbx: { code: 1006, reason: "" },
        })),
    },
  ],
});
