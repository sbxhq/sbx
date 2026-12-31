import type { SandboxId } from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import {
  ApiKeyRefused,
  ConnectionClosed,
  httpFailure,
  RequestRefused,
  SandboxUnreachable,
  UnexpectedAnswer,
} from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";

const RelayAnswer = Schema.Struct({ message: Schema.String });

/** Asked again this often while the sandbox wakes. */
const RETRY_INTERVAL = Duration.seconds(3);

const MAX_WAIT = Duration.minutes(5);

/** As `ssh`'s ProxyCommand: before its `ConnectTimeout` (`SshConfig.ts`), which wouldn't say why. */
const MAX_PROXY_WAIT = Duration.seconds(110);

const BROKE_OFF = "The connection to sbx broke off. Connect again.";

/** The connection went away without a close from sbx: its reason, if any, is the runtime's own. */
const CLOSED_WITHOUT_WORD = 1006;

const OPEN_TIMEOUT = Duration.seconds(20);

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL = Duration.millis(100);

/** Back to the start of the line, and the line cleared. */
const CLEAR_LINE = "\r\u001B[2K";

/** Written as it is: Bun prints `console.error` in red on a terminal, as if it were an error. */
const writeToTerminal = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(text);
  });

/** The sandbox is waking, or SSH in it isn't up yet: tried again. */
class NotYet extends Schema.TaggedError<NotYet>()("NotYet", { message: Schema.String }) {}

const textEncoder = new TextEncoder();

const bytesOf = (frame: Uint8Array | string) => {
  if (typeof frame === "string") return textEncoder.encode(frame);
  return frame;
};

/**
 * sbx's SSH relay for a sandbox: waits while it wakes, saying so on stderr, and carries a
 * connection over it. Nothing but the connection's bytes goes to stdout.
 */
export class Relay extends Context.Service<Relay>()("@sbx/cli/ssh/Relay", {
  make: Effect.gen(function* () {
    const { url, apiKey } = yield* SbxClient;
    const httpClient = yield* HttpClient.HttpClient;
    const stdio = yield* Stdio.Stdio;
    const headers = { "x-api-key": Redacted.value(apiKey) };
    const relayUrlOf = (sandboxId: SandboxId) => new URL(`/api/sandboxes/${sandboxId}/ssh`, url);

    /** Fails with `NotYet` while a connection wouldn't open, and for good when it never will. */
    const checkReady = (relayUrl: URL) =>
      httpClient.get(relayUrl, { headers }).pipe(
        Effect.mapError((httpClientError) => httpFailure(url, httpClientError)),
        Effect.flatMap(
          (
            response,
          ): Effect.Effect<void, ApiKeyRefused | NotYet | RequestRefused | UnexpectedAnswer> => {
            if (response.status === 204) return Effect.void;
            if (response.status === 401) {
              return Effect.fail(new ApiKeyRefused({ url: url.origin }));
            }
            return HttpClientResponse.schemaBodyJson(RelayAnswer)(response).pipe(
              Effect.mapError(
                () =>
                  new UnexpectedAnswer({
                    url: url.origin,
                    reason: `${relayUrl.pathname} answered ${response.status}`,
                  }),
              ),
              Effect.flatMap(({ message }): Effect.Effect<never, NotYet | RequestRefused> => {
                if (response.status === 503) return Effect.fail(new NotYet({ message }));
                return Effect.fail(new RequestRefused({ reason: message }));
              }),
            );
          },
        ),
      );

    /**
     * Retries `attempt` while the sandbox wakes. On a terminal it shows a spinner with sbx's latest
     * message and the time so far, then how long it took; elsewhere (an editor's log) each new
     * message once, as a line.
     */
    const whileWaking = Effect.fnUntraced(function* <A, R>(
      attempt: Effect.Effect<A, Effect.Error<ReturnType<typeof checkReady>>, R>,
      maxWait: Duration.Duration,
    ) {
      const onTerminal = process.stderr.isTTY;
      const startedAt = yield* Clock.currentTimeMillis;
      const waitingFor = yield* Ref.make<string | null>(null);
      const secondsSoFar = Clock.currentTimeMillis.pipe(
        Effect.map((now) => Math.round((now - startedAt) / 1000)),
      );
      const show = (message: string) =>
        Ref.getAndSet(waitingFor, message).pipe(
          Effect.flatMap((shownMessage) => {
            if (onTerminal || shownMessage === message) return Effect.void;
            return Console.error(`${message}…`);
          }),
        );
      const spinner = Effect.gen(function* () {
        let frame = 0;
        for (;;) {
          const message = yield* Ref.get(waitingFor);
          if (message !== null) {
            const spinnerFrame = SPINNER_FRAMES[frame % SPINNER_FRAMES.length] ?? "";
            yield* writeToTerminal(
              `${CLEAR_LINE}${spinnerFrame} ${message}… ${yield* secondsSoFar}s`,
            );
            frame += 1;
          }
          yield* Effect.sleep(SPINNER_INTERVAL);
        }
      });
      const retried = attempt.pipe(
        Effect.tapErrorTag("NotYet", ({ message }) => show(message)),
        Effect.retry({
          while: Schema.is(NotYet),
          schedule: Schedule.max([Schedule.spaced(RETRY_INTERVAL), Schedule.during(maxWait)]),
        }),
        Effect.catchTag("NotYet", ({ message }) =>
          Effect.fail(
            new SandboxUnreachable({
              reason: `No SSH after ${Duration.format(maxWait)}. ${message}. sbx sandbox history shows where it is.`,
            }),
          ),
        ),
      );
      if (!onTerminal) return yield* retried;
      const finish = Effect.fnUntraced(function* (succeeded: boolean) {
        if ((yield* Ref.get(waitingFor)) === null) return;
        yield* writeToTerminal(CLEAR_LINE);
        if (succeeded)
          yield* writeToTerminal(`Ready after ${yield* secondsSoFar}s.
`);
      });
      return yield* Effect.raceFirst(retried, spinner).pipe(
        Effect.onExit((exit) => finish(Exit.isSuccess(exit))),
      );
    });

    /** Wakes the sandbox and waits until SSH would get in: before an app that connects on its own. */
    const waitUntilReachable = (sandboxId: SandboxId) =>
      whileWaking(checkReady(relayUrlOf(sandboxId)), MAX_WAIT);

    /** `ssh`'s ProxyCommand: carries stdin and stdout to sshd in the sandbox. */
    const carryStdio = Effect.fn("Relay.carryStdio")(function* (sandboxId: SandboxId) {
      const relayUrl = relayUrlOf(sandboxId);
      const webSocketUrl = new URL(relayUrl);
      webSocketUrl.protocol = webSocketUrl.protocol.replace("http", "ws");
      const { reader, writer } = yield* whileWaking(
        Effect.gen(function* () {
          yield* checkReady(relayUrl);
          const socket = yield* Socket.makeWebSocket(webSocketUrl.href, {
            headers,
            openTimeout: OPEN_TIMEOUT,
          });
          const socketReader = yield* socket.reader.pipe(
            Effect.mapError(
              () => new NotYet({ message: "SSH in the sandbox isn't answering yet" }),
            ),
          );
          return { reader: socketReader, writer: yield* socket.writer };
        }),
        MAX_PROXY_WAIT,
      );
      const sendInput = stdio.stdin.pipe(
        Stream.runForEach((chunk) => writer.write(chunk)),
        Effect.andThen(writer.write(new Socket.CloseEvent(1000))),
        Effect.mapError(() => new ConnectionClosed({ reason: BROKE_OFF })),
      );
      const receiveOutput = Stream.fromEffectRepeat(reader.pull).pipe(
        Stream.flattenArray,
        Stream.map(bytesOf),
        Stream.run(stdio.stdout({ endOnDone: false })),
        Effect.catch((error) => {
          let reason = BROKE_OFF;
          // Whatever code sbx sent: `ssh` ends its side first, and only prints "Broken pipe" for ours.
          if (
            Socket.isSocketError(error) &&
            error.reason instanceof Socket.SocketCloseError &&
            error.reason.code !== CLOSED_WITHOUT_WORD &&
            error.reason.closeReason !== undefined &&
            error.reason.closeReason !== ""
          ) {
            reason = error.reason.closeReason;
          }
          return Effect.fail(new ConnectionClosed({ reason }));
        }),
      );
      yield* Effect.raceFirst(sendInput, receiveOutput);
    }, Effect.scoped);

    return { waitUntilReachable, carryStdio };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
