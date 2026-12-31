import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse, HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import type * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import { expect, it } from "vite-plus/test";

import { Auth } from "../apps/server/src/auth/Auth.ts";
import { Connection } from "../apps/server/src/connection/Connection.ts";
import { makeProviderClient } from "../apps/server/src/connection/provider/makeProviderClient.ts";
import { makeCircuitBreaker } from "../apps/server/src/external/calls.ts";
import { WorkerWebSockets } from "../apps/server/src/http/webSockets.ts";
import { SandboxCredential } from "../apps/server/src/sandbox/SandboxCredential.ts";
import { SandboxStore } from "../apps/server/src/sandbox/SandboxStore.ts";
import { SshRelay } from "../apps/server/src/ssh/SshRelay.ts";
import { Providers, SandboxStates } from "../packages/contract/src/index.ts";
import {
  organizationIdOf,
  sandboxIdOf,
  storedSandboxOf,
  unusedVerifications,
  userIdOf,
} from "../tools/oracles/access-fakes.ts";

// The relay between two stand-in WebSockets, over a server whose database fails now and then.

type Listener = (event: Socket.WebSocketEvent) => void;

class StandInWebSocket implements Socket.WebSocketLike {
  readyState = 1;
  readonly sent: Array<string | Uint8Array> = [];
  closedWith: { readonly code: number; readonly reason: string } | null = null;
  readonly #listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener) {
    const listeners = this.#listeners.get(type) ?? new Set<Listener>();
    this.#listeners.set(type, listeners.add(listener));
  }

  removeEventListener(type: string, listener: Listener) {
    this.#listeners.get(type)?.delete(listener);
  }

  send(frame: string | Uint8Array<ArrayBuffer>) {
    this.sent.push(frame);
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.closedWith = { code, reason };
  }

  receive(frame: string) {
    for (const listener of this.#listeners.get("message") ?? []) listener({ data: frame });
  }
}

const person = userIdOf(1);
const sandbox = storedSandboxOf({
  id: sandboxIdOf(1),
  organizationId: organizationIdOf(1),
  createdByUserId: person,
  state: SandboxStates.Running,
  externalId: "vm-1",
});

/** Opens a connection, then runs `use`; `database.down` makes every check of the access fail. */
const withConnection = (
  use: (relayed: {
    readonly client: StandInWebSocket;
    readonly machine: StandInWebSocket;
    readonly database: { down: boolean };
  }) => Effect.Effect<void>,
) => {
  const client = new StandInWebSocket();
  const machine = new StandInWebSocket();
  const database = { down: false };
  const services = SshRelay.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Auth)({
          verifications: unusedVerifications,
          personOf: () => {
            if (database.down) return Effect.die(new Error("Connection terminated unexpectedly"));
            return Effect.succeedSome(person);
          },
          isMember: () => Effect.succeed(true),
        }),
        Layer.mock(SandboxStore)({
          findOne: () => Effect.succeed(sandbox),
          ensure: () => Effect.succeed({ status: "ready", message: "The sandbox is running." }),
          markActive: () => Effect.void,
        }),
        Layer.effect(
          Connection,
          Effect.map(makeCircuitBreaker("Provider"), (circuitBreaker) =>
            Connection.of({
              clientFor: () =>
                Effect.succeed(
                  makeProviderClient(Providers.E2b, {
                    apiKey: Redacted.make("key"),
                    apiUrl: null,
                    settings: {},
                    httpClient: HttpClient.make((request) =>
                      Effect.succeed(
                        HttpClientResponse.fromWeb(
                          request,
                          Response.json({
                            templateID: "base",
                            sandboxID: "vm-1",
                            clientID: "client",
                            envdVersion: "0.2.0",
                            envdAccessToken: "envd-token",
                            trafficAccessToken: null,
                            domain: null,
                          }),
                        ),
                      ),
                    ),
                    callGuards: {
                      circuitBreaker,
                      circuitKey: "relay",
                      whenUnauthorized: Effect.void,
                    },
                  }),
                ),
            }),
          ),
        ),
        Layer.mock(SandboxCredential)({ guardTokenOf: () => Redacted.make("guard") }),
      ),
    ),
    Layer.provide(CircuitBreaker.layerStoreMemory()),
  );
  const request = HttpServerRequest.fromWeb(
    new Request("http://sbx.test/api/sandboxes/ssh", {
      headers: { upgrade: "websocket", connection: "Upgrade" },
    }),
  );
  return Effect.gen(function* () {
    const sshRelay = yield* SshRelay;
    const relaying = yield* Effect.forkChild(sshRelay.connect(request, sandbox.id));
    yield* TestClock.adjust("1 second");
    yield* use({ client, machine, database });
    yield* Fiber.interrupt(relaying);
  }).pipe(
    Effect.provideService(WorkerWebSockets, {
      accept: () => client,
      connect: () => Promise.resolve({ webSocket: machine, protocol: null }),
    }),
    Effect.provide(Layer.merge(services, TestClock.layer())),
    Effect.runPromise,
  );
};

it("keeps a connection open when one check of its access fails", () =>
  withConnection(
    Effect.fnUntraced(function* ({ client, machine, database }) {
      database.down = true;
      yield* TestClock.adjust("31 seconds");
      database.down = false;
      yield* TestClock.adjust("2 minutes");
      expect(client.closedWith).toBeNull();
      machine.receive("still here");
      yield* TestClock.adjust("1 second");
      expect(client.sent).toEqual(["still here"]);
    }),
  ));

it("closes it with a reason when its access can't be checked for minutes", () =>
  withConnection(
    Effect.fnUntraced(function* ({ client, database }) {
      database.down = true;
      yield* TestClock.adjust("10 minutes");
      expect(client.closedWith?.code).toBe(1011);
      expect(client.closedWith?.reason).toMatch(/connect again/u);
    }),
  ));
