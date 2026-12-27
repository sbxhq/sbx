import type * as Server from "../../../apps/server/src/worker.ts";
import { type ServerBinding, serverBindings } from "./bindings.ts";

export type Params = Readonly<Record<string, string | number>>;

export type Env = Partial<Record<ServerBinding, string>> & {
  readonly OPERATIONS: Workflow<Params>;
  readonly MAINTENANCE: Workflow<Params>;
  /** Deployed only: Miniflare has `SBX_DATABASE_URL`, and the web app runs on Vite. */
  readonly HYPERDRIVE?: Hyperdrive;
  readonly ASSETS?: Fetcher;
};

const configOf = (env: Env) => {
  const config: Record<string, string> = {};
  for (const name of serverBindings) {
    const value = env[name];
    if (value !== undefined && value !== "") config[name] = value;
  }
  if (env.HYPERDRIVE !== undefined) config["SBX_DATABASE_URL"] = env.HYPERDRIVE.connectionString;
  return config;
};

export const isError = (cause: unknown): cause is Error => cause instanceof Error;

const instancesOf = (workflow: Workflow<Params>): Server.WorkflowInstances => ({
  create: async (instanceId, params) => {
    try {
      await workflow.create({ id: instanceId, params });
      return true;
    } catch (cause) {
      if (isError(cause) && cause.message.includes("already_exists")) return false;
      throw cause;
    }
  },
  status: async (instanceId) => (await (await workflow.get(instanceId)).status()).status,
  restart: async (instanceId, fromStep) => {
    const instance = await workflow.get(instanceId);
    if (fromStep === null) return instance.restart();
    return instance.restart({ from: { name: fromStep } });
  },
  sendEvent: async (instanceId, eventType, payload) => {
    const instance = await workflow.get(instanceId);
    try {
      await instance.sendEvent({ type: eventType, payload });
    } catch (cause) {
      // An observation can arrive after the operation it would have woken has finished.
      const { status } = await instance.status();
      if (status === "complete" || status === "errored" || status === "terminated") return;
      throw cause;
    }
  },
});

const edgeCache: Server.EdgeCacheStore = {
  match: async (url) => {
    const cached = await caches.default.match(url);
    if (cached === undefined) return undefined;
    return cached.text();
  },
  put: (url, value, seconds) =>
    caches.default.put(
      url,
      new Response(value, { headers: { "cache-control": `max-age=${seconds}` } }),
    ),
  delete: async (url) => {
    await caches.default.delete(url);
  },
};

export const bindingsOf = (env: Env): Server.WorkerBindings => ({
  env: configOf(env),
  operations: instancesOf(env.OPERATIONS),
  maintenance: instancesOf(env.MAINTENANCE),
  edgeCache,
});

export const webSocketPairs: Server.WebSocketPairs = {
  accept: (protocol) => {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();
    const headers = new Headers();
    if (protocol !== null) headers.set("sec-websocket-protocol", protocol);
    return {
      webSocket: server,
      response: new Response(null, { status: 101, webSocket: client, headers }),
    };
  },
  connect: async (url, headers) => {
    // The headers hold the port's credentials, and the app in the VM may answer with a redirect.
    const response = await fetch(url.replace(/^ws/u, "http"), {
      headers: { ...headers, upgrade: "websocket" },
      redirect: "manual",
    });
    const webSocket = response.webSocket;
    if (webSocket === null) {
      // The URL is left out: its path can hold a sandbox's guard token, and this message is logged.
      throw new Error(`The WebSocket answered ${response.status} instead of an upgrade`);
    }
    webSocket.accept();
    return { webSocket, protocol: response.headers.get("sec-websocket-protocol") };
  },
};
