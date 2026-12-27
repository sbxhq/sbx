/**
 * This oracle owns which way a preview request reaches the app's port and what the client gets
 * back: `Preview.serve` (`apps/server/src/preview/Preview.ts`) with the sandbox's tunnel
 * (`Tunnel.endpointOf`, `apps/server/src/tunnel/Tunnel.ts`) and the provider's endpoint.
 *
 * ```ts
 * serve(GET web-<id>), tunnel connected for port 3000   // → https://t-<label>-3000.<preview domain>, no provider token
 * serve(GET web-<id>), no tunnel, or not connected       // → the provider's endpoint for the port, with its token
 * serve(…), the answer is Cloudflare's 502 page or a 530 // → sbx's retrying page, 503
 * serve(…), the app answers its own 502                   // → that 502, as the app sent it
 * serve(…), the sandbox is paused                         // → woken as the visitor, retrying page
 * ```
 *
 * A 502 can come from three places: the provider saying nothing listens, Cloudflare saying the
 * tunnel can't reach the port, or the app itself. Only the first two mean "wait"; which of them a
 * 502 is depends on the way the request took, so a tunnel's 502 must never be read by the
 * provider's rule, nor the other way round.
 *
 * The parts: the route (the sandbox's state, its app's state, the recipe's preview and port, and
 * its tunnel), the way (the tunnel's hostname once its connector is up and it routes the port, else
 * the provider's endpoint), and the answer (closed by that way's rule, or the app's).
 *
 * For every route and answer: a request for a preview of a running sandbox goes the tunnel's way
 * exactly when its tunnel is connected, has an id at Cloudflare and routes the port, and the
 * provider's way otherwise, carrying the provider's credentials only then; a port the provider
 * reserves is refused (403) on the provider's way; a port with a health path is forwarded only once
 * a GET of it succeeds; an answer that way's rule reads as closed gives sbx's retrying page, and
 * any other reaches the client as the app sent it (docs/design.md, "What a request does", "A tunnel
 * per sandbox", "Reaching a port at the provider"). No sandbox, a deleting one, or a preview the
 * recipe doesn't name answers 404; a sandbox that isn't running is asked to run as the visitor and
 * answers the retrying page, 502 once it failed.
 *
 * The model reads the route and the answers from the history alone. The driver runs the real
 * `Preview` with the real `Tunnel` and `PreviewProxy`, an `HttpClient` that answers as the tunnel's
 * or the provider's host would, and fakes for the database's sandbox and the provider's client; it
 * records where each upstream request went, with which credentials, and what the client got.
 *
 * Limits: one request per history, so the data center's memory of a port that answered and the
 * isolate's of an endpoint are not varied; the waiting page's `/.sbx/status` poll and WebSockets are
 * not driven. Which sbx page is shown is told by its status only.
 */
import {
  ConnectionId,
  newId,
  OrganizationId,
  SandboxId,
  type SandboxState,
  UserId,
} from "@sbx/contract";
import {
  isPortClosedBy,
  type ProviderClient,
} from "@sbx/server/connection/provider/ProviderClient";
import { Connection } from "@sbx/server/connection/Connection";
import { PreviewVisitor } from "@sbx/server/preview/PreviewAuthentication";
import { Actor, SandboxStore } from "@sbx/server/sandbox/SandboxStore";
import { ServerConfig } from "@sbx/server/ServerConfig";
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { loadedOrCrash } from "./loadedOrCrash.ts";

const SANDBOX_ID = Schema.decodeSync(SandboxId)("sandbox_01kd6h8w3nf2t4m5q7r9s0v1x2");
const ORGANIZATION_ID = Schema.decodeSync(OrganizationId)(newId("organization"));
const CONNECTION_ID = Schema.decodeSync(ConnectionId)(newId("connection"));
const VISITOR = Schema.decodeSync(UserId)(newId("user"));
const PREVIEW_DOMAIN = "preview.test";
const TUNNEL_LABEL = "5f1d0c9e";
const PROVIDER_TOKEN_HEADER = "x-provider-token";
const PROVIDER_TOKEN = "provider-secret";
const RESERVED_PORT = 49_983;
const CLOUDFLARE_PAGE = "<title>502 Bad gateway | Cloudflare</title>";
const PROVIDER_CLOSED = "Port is not open";
/** The provider's rule: a 502 whose body says the port isn't open. */
const isProviderPortClosed = isPortClosedBy([{ status: 502, bodyIncludes: ["port is not open"] }]);

const ANSWERS = [
  "ok",
  "app 401",
  "app 502",
  "provider closed",
  "cloudflare 502",
  "cloudflare 530",
] as const;
type Answer = (typeof ANSWERS)[number];

const serveHistories = fc.record({
  state: fc.constantFrom<SandboxState | "none">(
    "running",
    "running",
    "running",
    "paused",
    "creating",
    "failed",
    "deleting",
    "none",
  ),
  applicationState: fc.constantFrom("healthy", "unverified", "starting", "failed"),
  port: fc.constantFrom(3000, 5173, RESERVED_PORT),
  health: fc.constantFrom<string | null>(null, "/health"),
  asksFor: fc.constantFrom("web", "docs"),
  tunnel: fc.option(
    fc.record({
      connected: fc.boolean(),
      cloudflareTunnelId: fc.constantFrom<string | null>("cf-1", null),
      routesThePort: fc.boolean(),
    }),
  ),
  healthAnswer: fc.constantFrom<Answer>(...ANSWERS),
  answer: fc.constantFrom<Answer>(...ANSWERS),
});
type ServeHistory = typeof serveHistories extends fc.Arbitrary<infer History> ? History : never;

const recipeOf = (serveHistory: ServeHistory) => {
  let portSettings = `${serveHistory.port}`;
  if (serveHistory.health !== null)
    portSettings = `{ port: ${serveHistory.port}, health: ${serveHistory.health} }`;
  return `processes:\n  web:\n    run: bun dev\n    ports:\n      web: ${portSettings}\n`;
};

// ---------------------------------------------------------------------------------------------
// The model.

const tunnelOrigin = (port: number) => `https://t-${TUNNEL_LABEL}-${port}.${PREVIEW_DOMAIN}`;
const providerOrigin = (port: number) => `https://${port}-vm-1.provider.test`;

/** Through the tunnel: its connector is up, Cloudflare knows it, and it routes the port. */
const goesThroughTunnel = (serveHistory: ServeHistory) =>
  serveHistory.tunnel !== null &&
  serveHistory.tunnel.connected &&
  serveHistory.tunnel.cloudflareTunnelId !== null &&
  serveHistory.tunnel.routesThePort;

/** Whether the way the request took reads this answer as "nothing listens". */
const isClosedOnWay = (answer: Answer, throughTunnel: boolean) => {
  if (throughTunnel) return answer === "cloudflare 502" || answer === "cloudflare 530";
  return answer === "provider closed";
};

const statusOf = (answer: Answer) => {
  if (answer === "ok") return 200;
  if (answer === "app 401") return 401;
  if (answer === "cloudflare 530") return 530;
  return 502;
};

type Upstream = {
  readonly origin: string;
  readonly path: string;
  readonly providerToken: boolean;
};

type Expected = {
  readonly client: { readonly from: "app" | "sbx"; readonly status: number };
  readonly upstream: ReadonlyArray<Upstream>;
  readonly woken: ReadonlyArray<string>;
  readonly states: ReadonlyArray<string>;
};

/** sbx's retrying page: 502 once the sandbox or its app failed, 503 while on the way. */
const progressStatusOf = (serveHistory: ServeHistory) => {
  if (serveHistory.state === "failed") return 502;
  if (serveHistory.state === "running" && serveHistory.applicationState === "failed") return 502;
  return 503;
};

const page = (status: number) => ({ from: "sbx" as const, status });

const model = (serveHistory: ServeHistory): Expected => {
  const states = new Set<string>();
  const nothing = { upstream: [], woken: [] };
  if (serveHistory.state === "none" || serveHistory.state === "deleting")
    return { client: page(404), ...nothing, states: ["no sandbox to serve"] };
  if (serveHistory.asksFor !== "web")
    return { client: page(404), ...nothing, states: ["a preview the recipe doesn't name"] };
  if (serveHistory.state !== "running") {
    states.add("a sandbox that isn't running");
    return {
      client: page(progressStatusOf(serveHistory)),
      upstream: [],
      woken: ["running"],
      states: [...states],
    };
  }
  const throughTunnel = goesThroughTunnel(serveHistory);
  if (throughTunnel) states.add("through the tunnel");
  else if (serveHistory.tunnel !== null) states.add("a tunnel that can't take the port");
  else states.add("no tunnel");
  if (!throughTunnel && serveHistory.port === RESERVED_PORT) {
    states.add("a port the provider reserves");
    return { client: page(403), ...nothing, states: [...states] };
  }
  let origin = providerOrigin(serveHistory.port);
  if (throughTunnel) origin = tunnelOrigin(serveHistory.port);
  const upstream: Array<Upstream> = [];
  const asked = (path: string) => upstream.push({ origin, path, providerToken: !throughTunnel });
  if (serveHistory.health !== null) {
    asked(serveHistory.health);
    const ready =
      !isClosedOnWay(serveHistory.healthAnswer, throughTunnel) &&
      statusOf(serveHistory.healthAnswer) < 400;
    if (!ready) {
      states.add("a health path that doesn't answer yet");
      return {
        client: page(progressStatusOf(serveHistory)),
        upstream,
        woken: [],
        states: [...states],
      };
    }
  }
  asked("/page?x=1");
  if (isClosedOnWay(serveHistory.answer, throughTunnel)) {
    states.add("an answer that says nothing listens");
    return {
      client: page(progressStatusOf(serveHistory)),
      upstream,
      woken: [],
      states: [...states],
    };
  }
  if (statusOf(serveHistory.answer) === 502 || statusOf(serveHistory.answer) === 530)
    states.add("an error of the app's that looks like the other way's");
  return {
    client: { from: "app", status: statusOf(serveHistory.answer) },
    upstream,
    woken: [],
    states: [...states],
  };
};

// ---------------------------------------------------------------------------------------------
// The driver.

const bodyOf = (answer: Answer) => {
  if (answer === "provider closed") return PROVIDER_CLOSED;
  if (answer === "cloudflare 502") return CLOUDFLARE_PAGE;
  if (answer === "app 502") return "Bad gateway: the app's own";
  return "from the app";
};

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    SBX_DATABASE_URL: "postgres://oracle@127.0.0.1:1/none",
    BETTER_AUTH_SECRET: "an oracle's secret that is long enough",
    BETTER_AUTH_URL: "https://app.test",
    SBX_PREVIEW_URL: `https://${PREVIEW_DOMAIN}`,
    SBX_CONTROLLERS_KEY: "controllers",
    SBX_TUNNEL_API_TOKEN: "tunnel-token",
    SBX_TUNNEL_ACCOUNT_ID: "account",
    SBX_TUNNEL_ZONE_ID: "zone",
  }),
);

const unused = () => Effect.die("not used by a preview");

const providerClientOf = (): ProviderClient => ({
  providerId: "e2b",
  checkKey: unused(),
  create: unused,
  state: unused,
  pause: unused,
  resume: unused,
  destroy: unused,
  destroyLeaks: unused,
  labelledSandboxes: unused(),
  webhooks: Option.none(),
  exec: unused,
  buildImage: unused,
  discardBuild: unused,
  deleteImage: unused,
  portEndpoint: ({ port }) =>
    Effect.succeed({
      origin: Redacted.make(providerOrigin(port)),
      headers: { [PROVIDER_TOKEN_HEADER]: Redacted.make(PROVIDER_TOKEN) },
      cookies: {},
    }),
  isPortClosed: isProviderPortClosed,
  reservedPorts: [RESERVED_PORT],
});

const driver = async (
  serveHistory: ServeHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const loaded = await loadedOrCrash(() =>
    Promise.all([
      import("@sbx/server/preview/Preview"),
      import("@sbx/server/preview/PreviewProxy"),
      import("@sbx/server/preview/PreviewRouteCache"),
      import("@sbx/server/tunnel/Tunnel"),
    ]),
  );
  if ("crashed" in loaded) {
    observe("client", loaded);
    observe("upstream", []);
    observe("woken", []);
    return;
  }
  const [{ Preview }, { PreviewProxy }, { PreviewRouteCache }, { Tunnel }] = loaded.modules;
  const upstream: Array<Upstream> = [];
  const woken: Array<string> = [];
  const httpClient = HttpClient.make((request, url) =>
    Effect.sync(() => {
      upstream.push({
        origin: url.origin,
        path: `${url.pathname}${url.search}`,
        providerToken: request.headers[PROVIDER_TOKEN_HEADER] === PROVIDER_TOKEN,
      });
      let answer = serveHistory.answer;
      if (serveHistory.health !== null && url.pathname === serveHistory.health)
        answer = serveHistory.healthAnswer;
      return HttpClientResponse.fromWeb(
        request,
        new Response(bodyOf(answer), {
          status: statusOf(answer),
          headers: { "x-app": "answered" },
        }),
      );
    }),
  );
  const sandboxStore = Layer.mock(SandboxStore, {
    previewRouteOf: (sandboxId) =>
      Effect.sync(() => {
        if (sandboxId !== SANDBOX_ID || serveHistory.state === "none") return Option.none();
        const { tunnel } = serveHistory;
        let sandboxTunnel = null;
        if (tunnel !== null) {
          let ports = [serveHistory.port + 1];
          if (tunnel.routesThePort) ports = [serveHistory.port];
          sandboxTunnel = {
            cloudflareTunnelId: tunnel.cloudflareTunnelId,
            connected: tunnel.connected,
            label: TUNNEL_LABEL,
            ports,
          };
        }
        let externalId: string | null = "vm-1";
        if (serveHistory.state === "creating") externalId = null;
        return Option.some({
          sandboxId,
          organizationId: ORGANIZATION_ID,
          connectionId: CONNECTION_ID,
          state: serveHistory.state,
          applicationState: serveHistory.applicationState,
          externalId,
          revision: 1,
          sbxYaml: recipeOf(serveHistory),
          repositoryName: "acme/app",
          previewAccess: "public" as const,
          tunnel: sandboxTunnel,
        });
      }),
    markActive: () => Effect.void,
    ensure: ({ goal }) =>
      Effect.sync(() => woken.push(goal)).pipe(
        Effect.as({ status: "wait", message: "The sandbox changed. Checking again." } as const),
      ),
  });
  const connection = Layer.mock(Connection, {
    clientFor: () => Effect.succeed(providerClientOf()),
  });
  const previewLayer = Preview.layerNoDeps.pipe(
    Layer.provide(PreviewRouteCache.layerNoDeps),
    Layer.provide(
      PreviewProxy.layerNoDeps.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient)),
      ),
    ),
    Layer.provide(Layer.mergeAll(sandboxStore, connection, Tunnel.layer)),
    Layer.provide(ServerConfig.layer),
    Layer.provide(configLayer),
  );
  const requestHost = `${serveHistory.asksFor}-${SANDBOX_ID.slice(-26)}.${PREVIEW_DOMAIN}`;
  const program = Effect.gen(function* () {
    const preview = yield* Preview;
    const served = yield* preview.serve(
      HttpServerRequest.fromWeb(
        new Request(`https://${requestHost}/page?x=1`, { headers: { host: requestHost } }),
      ),
    );
    const webResponse = HttpServerResponse.toWeb(served);
    let from: "app" | "sbx" = "sbx";
    if (webResponse.headers.get("x-app") === "answered") from = "app";
    return { from, status: webResponse.status };
  }).pipe(
    Effect.provideService(PreviewVisitor, { actor: Actor.Person({ userId: VISITOR }) }),
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the driver is this program's entry point
    Effect.provide(previewLayer),
  );
  try {
    observe("client", await Effect.runPromise(program));
  } catch (error) {
    // A mutant that breaks serving is an observation the check rejects, not a crash.
    observe("client", { crashed: String(error) });
  }
  observe("upstream", upstream);
  observe("woken", woken);
};

// ---------------------------------------------------------------------------------------------
// The check, and the histories that reach each edge.

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const running = (
  generatedServeHistory: ServeHistory,
  overrides: Partial<ServeHistory>,
): ServeHistory => ({
  ...generatedServeHistory,
  state: "running",
  applicationState: "healthy",
  asksFor: "web",
  port: 3000,
  health: null,
  ...overrides,
});
const connectedTunnel = { connected: true, cloudflareTunnelId: "cf-1", routesThePort: true };

const constructed = [
  {
    name: "Cloudflare's 502 through the tunnel",
    enters: ["through the tunnel", "an answer that says nothing listens"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { tunnel: connectedTunnel, answer: "cloudflare 502" }),
  },
  {
    name: "the app's own 502 through the tunnel",
    enters: ["through the tunnel", "an error of the app's that looks like the other way's"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { tunnel: connectedTunnel, answer: "app 502" }),
  },
  {
    name: "the provider's closed answer through the tunnel",
    enters: ["through the tunnel", "an error of the app's that looks like the other way's"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { tunnel: connectedTunnel, answer: "provider closed" }),
  },
  {
    name: "Cloudflare's 530 at the provider",
    enters: ["no tunnel", "an error of the app's that looks like the other way's"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { tunnel: null, answer: "cloudflare 530" }),
  },
  {
    name: "a tunnel whose connector isn't up",
    enters: ["a tunnel that can't take the port", "an answer that says nothing listens"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, {
        tunnel: { ...connectedTunnel, connected: false },
        answer: "provider closed",
      }),
  },
  {
    name: "a tunnel Cloudflare doesn't know, a port it doesn't route",
    enters: ["a tunnel that can't take the port"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, {
        tunnel: { connected: true, cloudflareTunnelId: null, routesThePort: false },
        answer: "ok",
      }),
  },
  {
    name: "a reserved port, through the tunnel and not",
    enters: ["a port the provider reserves"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { tunnel: null, port: RESERVED_PORT }),
  },
  {
    name: "a health path that isn't up",
    enters: ["a health path that doesn't answer yet"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { health: "/health", healthAnswer: "app 401", answer: "ok" }),
  },
  {
    name: "a paused sandbox",
    enters: ["a sandbox that isn't running"],
    build: (generatedServeHistory: ServeHistory): ServeHistory => ({
      ...generatedServeHistory,
      state: "paused",
      asksFor: "web",
    }),
  },
  {
    name: "a deleted sandbox",
    enters: ["no sandbox to serve"],
    build: (generatedServeHistory: ServeHistory): ServeHistory => ({
      ...generatedServeHistory,
      state: "deleting",
    }),
  },
  {
    name: "a preview the recipe doesn't name",
    enters: ["a preview the recipe doesn't name"],
    build: (generatedServeHistory: ServeHistory) =>
      running(generatedServeHistory, { asksFor: "docs" }),
  },
];

const histories = {
  arbitrary: serveHistories,
  states: [
    "through the tunnel",
    "a tunnel that can't take the port",
    "no tunnel",
    "a port the provider reserves",
    "a health path that doesn't answer yet",
    "an answer that says nothing listens",
    "an error of the app's that looks like the other way's",
    "a sandbox that isn't running",
    "no sandbox to serve",
    "a preview the recipe doesn't name",
  ],
  runs: 80,
  fixedSeeds: [1],
  constructed,
};

const replaced = (trace: ReadonlyArray<Observation>, checkpoint: string, value: object) =>
  trace.map((observation) => {
    if (observation.checkpoint !== checkpoint) return observation;
    return { ...observation, value };
  });

oracleProperty({
  id: "preview/way-to-the-port",
  owns: ["apps/server/src/preview/Preview.ts", "apps/server/src/tunnel/Tunnel.ts"],
  law: {
    statement:
      "For every route of a running sandbox, a preview request reaches the app at https://t-<label>-<port>.<preview domain> without the provider's credentials exactly when its tunnel is connected, has an id at Cloudflare and routes the port, and at the provider's endpoint for the port with its credentials otherwise; a port the provider reserves is never asked on the provider's way; a port with a health path is asked at it first.",
    authority:
      "docs/design.md, \"A tunnel per sandbox\" (Tunnel.endpointOf(route's tunnel, port): connected ─▶ fetch https://t-<label>-<port>.<preview domain>; none ─▶ the provider's proxy; connected is set once the connector registered) and \"Reaching a port at the provider\" (reservedPorts, which sbx never forwards); AGENTS.md (previews reach the app's port through the sandbox's tunnel once its connector is up, else through the provider's private address).",
    limits: "One request per history: the readiness and endpoint caches are not varied.",
  },
  histories,
  model: (serveHistory) => model(serveHistory),
  reached: (_serveHistory, _trace, expected) => expected.states,
  driver,
  check: (_serveHistory, observations, expected) =>
    differs("upstream", "way to the port", observed(observations, "upstream"), expected.upstream) ??
    pass,
  calibrations: [
    {
      name: "the provider asked while the tunnel is up",
      law: "way to the port",
      history: { constructed: "the app's own 502 through the tunnel" },
      corrupt: (trace) =>
        replaced(trace, "upstream", [
          { origin: providerOrigin(3000), path: "/page?x=1", providerToken: true },
        ]),
    },
  ],
});

oracleProperty({
  id: "preview/closed-or-the-app",
  owns: ["apps/server/src/preview/Preview.ts"],
  law: {
    statement:
      "For every route and answer, the client gets sbx's retrying page (503 on the way, 502 once the sandbox or its app failed) when the answer is the way's own for a port nothing listens on (Cloudflare's 502 page or a 530 through the tunnel, the provider's closed answer through the provider) or a health path hasn't answered with a success yet, and the app's answer as it sent it otherwise, a 502 of the app's own included; no sandbox, a deleting one or a preview the recipe doesn't name answers 404; a reserved port on the provider's way 403; a sandbox that isn't running is asked to run, as the visitor, and answers the retrying page.",
    authority:
      "docs/design.md, \"What a request does\" (the provider's answer for a port nothing listens on ─▶ retrying page; any other answer ─▶ the client, as it is; paused ─▶ resume ─▶ retrying page; failed ─▶ failed page (502); deleting, or no such sandbox ─▶ 404; on the way 503, a failure 502) and \"A tunnel per sandbox\" (Cloudflare's own 502 page and its 530 read as closed; the app's own 502 reaches the browser); Preview.ts (a port no preview names isn't served).",
    limits: "sbx's pages are told apart by status only; their text is not checked.",
  },
  histories,
  model: (serveHistory) => model(serveHistory),
  reached: (_serveHistory, _trace, expected) => expected.states,
  driver,
  check: (_serveHistory, observations, expected) =>
    differs("client", "closed or the app", observed(observations, "client"), expected.client) ??
    differs("woken", "closed or the app", observed(observations, "woken"), expected.woken) ??
    pass,
  calibrations: [
    {
      name: "Cloudflare's page shown to the client",
      law: "closed or the app",
      history: { constructed: "Cloudflare's 502 through the tunnel" },
      corrupt: (trace) => replaced(trace, "client", { from: "app", status: 502 }),
    },
  ],
});
