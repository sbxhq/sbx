/**
 * This oracle owns what a preview's HTTP request and answer look like on each side of sbx's proxy:
 * the request the app's port endpoint gets and the response the client gets from
 * `PreviewProxy.forwardHttp`, `probe` and `forwardWebSocket` (`apps/server/src/preview/PreviewProxy.ts`).
 *
 * ```ts
 * forwardHttp(GET /a with cookie "__Host-sbx_preview=…; app=1" and x-api-key, endpoint { authorization })
 *   // → upstream GET <endpoint origin>/a with authorization and cookie "app=1", no x-api-key
 * forwardHttp(…), the app answers "Authorization: …"   // → the client gets no header named like the endpoint's
 * forwardHttp(…), the app answers "Location: <endpoint origin>?step=2"   // → Location: <preview origin>/?step=2
 * forwardHttp(…), the app answers a body with no Content-Type   // → the client gets none either
 * ```
 *
 * The endpoint's headers are how sbx gets past a provider's private proxy, so they must reach the
 * provider and never the client. Which header is the endpoint's? Sprites' client names its token
 * `Authorization`, Boxd's `authorization`, and HTTP header names have no case (RFC 9110 §5.1), so an
 * app that echoes its request's `authorization` back must lose it whatever case either side wrote.
 *
 * Three moving parts make the answer: the endpoint (its origin, headers and cookies, which sbx adds
 * and the client never sees), sbx's own (its preview cookie and `x-api-key`, which the app never
 * sees, nor sets), and the preview's origin (what the app's redirects and `X-Forwarded-*` name in
 * place of the endpoint's).
 *
 * For every request and endpoint, the upstream request is the client's, at the endpoint's origin
 * with the client's path, minus one connection's own headers and sbx's own, minus `Origin` and
 * `Sec-Fetch-*` when it comes from the preview's own pages, plus `X-Forwarded-Host`/`-Proto` naming
 * the preview, `X-Forwarded-For` naming the client, and the endpoint's headers and cookies in place
 * of any the client sent under those names (docs/design.md, "Reaching a port at the provider"). For
 * every answer of the app's, the client gets its status, body and headers, minus framing headers
 * and any header named like one of the endpoint's in any case; a `Location` at the endpoint's
 * origin, or at the port on `localhost`, names the preview's origin with the same path, query and
 * fragment; and the cookie jar a browser builds from its `Set-Cookie`s (RFC 6265 §5.3) is the one the
 * app's would build without sbx's and the endpoint's cookies and without any `Domain`. A path never
 * chooses the host: `//elsewhere/x` stays a path at the endpoint.
 *
 * The model computes the expected upstream request and the expected response from the history alone,
 * with WHATWG URL parsing for paths and Locations and its own RFC 6265 cookie jar. The driver builds
 * the client's request as a Worker gets it (a web `Request` through `HttpServerRequest.fromWeb`),
 * gives `PreviewProxy` an `HttpClient` that records what it is asked and answers as `fetch` would,
 * and records both sides. Histories vary the method, path, client headers and cookies, the
 * endpoint's headers (in either case) and cookies, and the app's status, headers, `Location` and
 * `Set-Cookie`s; constructed histories reach each edge every run.
 *
 * Limits: `traceparent`, `tracestate` and `b3`, which Effect's HTTP client adds for tracing, are left
 * out on both sides. Headers a `Connection` header names (RFC 9110 §7.6.1) are not generated. Cookie
 * attributes are the ones RFC 6265 defines with valid values; nameless cookies are not generated.
 *
 * Two more laws share the histories: the readiness probe (`probe`) sends only the endpoint's
 * credentials, and a WebSocket upgrade opens the app's WebSocket at the endpoint with the same
 * headers as HTTP plus the client's subprotocols. The driver's endpoint refuses every WebSocket, so
 * only the open is checked.
 */
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import { expect, vi } from "vitest";

import {
  driverOf,
  ENDPOINT_ORIGIN,
  model,
  OWN_COOKIE,
  OWN_HEADER,
  PORT,
  PREVIEW_ORIGIN,
  type ProxyHistory,
  type ProxyPart,
  proxyHistories,
} from "./preview-proxy-model.ts";

// ---------------------------------------------------------------------------------------------
// The check, and the histories that reach each edge.

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const changeObservation = (
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  rewriteValue: (value: Record<string, unknown>) => Record<string, unknown>,
) =>
  trace.map((observation) => {
    const { value } = observation;
    if (observation.checkpoint !== checkpoint || typeof value !== "object" || value === null)
      return observation;
    return { ...observation, value: rewriteValue({ ...value }) };
  });

const withClientHeader = (
  proxyHistory: ProxyHistory,
  name: string,
  value: string,
): ProxyHistory => ({
  ...proxyHistory,
  // First, so the arbitrary's bound of 12 cuts a generated header, never this one.
  clientHeaders: [
    [name, value],
    ...proxyHistory.clientHeaders.filter(([existing]) => existing !== name).slice(0, 10),
  ],
});

/** The app answers: a method `fetch` sends, and an endpoint that answers. */
const answering = (proxyHistory: ProxyHistory): ProxyHistory => {
  if (proxyHistory.method === "PROPFIND")
    return { ...proxyHistory, method: "GET", endpoint: "answers" };
  return { ...proxyHistory, endpoint: "answers" };
};

const constructed = [
  {
    name: "a request from the preview's own pages",
    enters: ["a request from the preview's own pages"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory =>
      withClientHeader(
        withClientHeader({ ...generatedProxyHistory, method: "POST" }, "origin", PREVIEW_ORIGIN),
        "sec-fetch-mode",
        "cors",
      ),
  },
  {
    name: "a request from another site",
    enters: ["a request from another site"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory =>
      withClientHeader(
        withClientHeader(
          {
            ...generatedProxyHistory,
            clientHeaders: generatedProxyHistory.clientHeaders.filter(
              ([name]) => name !== "origin",
            ),
          },
          "sec-fetch-site",
          "cross-site",
        ),
        "origin",
        "https://elsewhere.test",
      ),
  },
  {
    name: "sbx's cookie, x-api-key and the endpoint's cookie from the client",
    enters: ["sbx's cookie from the client", "a client cookie named like the endpoint's"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory =>
      withClientHeader(
        {
          ...generatedProxyHistory,
          clientCookies: [
            [OWN_COOKIE, "sealed"],
            ["_port_auth", "forged"],
            ["app", "v1"],
          ],
          endpointCookies: [["_port_auth", "secret-port"]],
        },
        OWN_HEADER,
        "personal-key",
      ),
  },
  {
    name: "a client header named like the endpoint's",
    enters: ["a client header named like the endpoint's", "the client's address is known"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory =>
      withClientHeader(
        {
          ...generatedProxyHistory,
          remoteAddress: "198.51.100.7",
          endpointHeaders: [["X-Daytona-Preview-Token", "secret-d"]],
        },
        "x-daytona-preview-token",
        "forged",
      ),
  },
  {
    name: "a path starting with //",
    enters: ["a path starting with //"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...generatedProxyHistory,
      path: "//elsewhere.test/x",
      absoluteTarget: null,
    }),
  },
  {
    name: "a target in absolute form",
    enters: ["a target in absolute form"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...generatedProxyHistory,
      absoluteTarget: "https://elsewhere.test/steal?x=1",
    }),
  },
  {
    name: "the app echoes the endpoint's Authorization",
    enters: ["the app answers an endpoint header in another case"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      status: 200,
      endpointHeaders: [["Authorization", "secret-bearer"]],
      responseHeaders: [
        ["authorization", "secret-bearer"],
        ["content-type", "text/plain"],
      ],
    }),
  },
  {
    name: "the app echoes the endpoint's header as written",
    enters: ["the app answers an endpoint header"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      endpointHeaders: [["e2b-traffic-access-token", "secret-e2b"]],
      responseHeaders: [["E2B-Traffic-Access-Token", "secret-e2b"]],
    }),
  },
  {
    name: "the app repeats a header and names the endpoint in another",
    enters: [
      "the app repeats a header",
      "the app names the endpoint in a header other than Location",
    ],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      responseHeaders: [
        ["vary", "v1"],
        ["x-app-r", `${ENDPOINT_ORIGIN}/x`],
        ["vary", "abc"],
      ],
    }),
  },
  {
    name: "the app answers a body without a content type",
    enters: ["the app answers a body without a content type"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      method: "GET",
      status: 200,
      body: "app body",
      responseHeaders: generatedProxyHistory.responseHeaders.filter(
        ([name]) => name.toLowerCase() !== "content-type",
      ),
    }),
  },
  {
    name: "a redirect to the endpoint with only a query",
    enters: ["a Location at the app's address", "a Location at the app's address with no path"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      status: 302,
      location: { kind: "endpoint", origin: ENDPOINT_ORIGIN, rest: "?step=2" },
    }),
  },
  {
    name: "a redirect to the endpoint written in capitals",
    enters: ["a Location at the app's address", "a Location at the endpoint, written another way"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      status: 301,
      location: { kind: "endpoint", origin: "HTTPS://3000-VM7.Provider.Test", rest: "/next" },
    }),
  },
  {
    name: "a redirect to the port on localhost",
    enters: ["a Location at the app's address"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      status: 302,
      location: { kind: "endpoint", origin: `http://localhost:${PORT}`, rest: "/a/b?c=1" },
    }),
  },
  {
    name: "the app sets sbx's, the endpoint's and a Domain cookie",
    enters: [
      "the app sets sbx's cookie",
      "the app sets the endpoint's cookie",
      "the app sets a Domain cookie",
    ],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      method: "GET",
      endpointCookies: [["_modal_connect_token", "secret-modal"]],
      setCookies: [
        { name: OWN_COOKIE, value: "forged", attributes: ["Path=/", "Secure"] },
        { name: "_modal_connect_token", value: "abc", attributes: [] },
        { name: "app", value: "v1", attributes: [" DOMAIN = preview.test", "Path=/", "HttpOnly"] },
      ],
    }),
  },
  {
    name: "a 502 from the provider",
    enters: ["a 502 answer"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...answering(generatedProxyHistory),
      method: "GET",
      status: 502,
      body: "Port closed",
    }),
  },
  {
    name: "a method fetch can't send",
    enters: ["a method fetch can't send"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...generatedProxyHistory,
      method: "PROPFIND",
    }),
  },
  {
    name: "an endpoint that doesn't answer",
    enters: ["an endpoint that doesn't answer"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory => ({
      ...generatedProxyHistory,
      method: "GET",
      endpoint: "is unreachable",
    }),
  },
  {
    name: "a WebSocket that asks for subprotocols",
    enters: ["a WebSocket that asks for subprotocols"],
    build: (generatedProxyHistory: ProxyHistory): ProxyHistory =>
      withClientHeader(generatedProxyHistory, "sec-websocket-protocol", "vite-hmr ,, v2"),
  },
];

const STATES = [
  "a request from the preview's own pages",
  "a request from another site",
  "sbx's cookie from the client",
  "a client cookie named like the endpoint's",
  "a client header named like the endpoint's",
  "the client's address is known",
  "a path starting with //",
  "a target in absolute form",
  "the app answers an endpoint header in another case",
  "the app answers an endpoint header",
  "the app answers a body without a content type",
  "a Location at the app's address",
  "a Location at the app's address with no path",
  "a Location at the endpoint, written another way",
  "the app sets sbx's cookie",
  "the app sets the endpoint's cookie",
  "the app sets a Domain cookie",
  "a 502 answer",
  "the app repeats a header",
  "the app names the endpoint in a header other than Location",
  "a method fetch can't send",
  "an endpoint that doesn't answer",
  "a WebSocket that asks for subprotocols",
];

/**
 * Production loads again in each test, so its module-level values (the deadlines, the header lists)
 * are reached by every law's tests, not only by the first test that imports it. Once per test, not
 * per history, which would take several times as long.
 */
let loadedFor: string | undefined;
const freshDriverOf = (proxyPart: ProxyPart) => {
  const driver = driverOf(proxyPart);
  return (proxyHistory: ProxyHistory, observe: (checkpoint: string, value: unknown) => void) => {
    const { currentTestName } = expect.getState();
    if (currentTestName !== loadedFor) {
      loadedFor = currentTestName;
      vi.resetModules();
    }
    return driver(proxyHistory, observe);
  };
};

const histories = {
  arbitrary: proxyHistories,
  states: STATES,
  runs: 150,
  fixedSeeds: [1],
  constructed,
};

oracleProperty({
  id: "preview/upstream-request",
  owns: ["apps/server/src/preview/PreviewProxy.ts"],
  law: {
    statement:
      "For every client request and port endpoint, the upstream request is the client's method, body and path at the endpoint's origin, with the client's headers minus one connection's own (RFC 9110 §7.6.1), Host, sbx's cookie and x-api-key, and Origin and Sec-Fetch-* when it comes from the preview's own pages; plus X-Forwarded-Host/-Proto naming the preview, X-Forwarded-For ending with the client's address, and exactly the endpoint's headers and cookies in place of any the client sent under those names, asked of fetch with redirects not followed and nothing cached on the way; a method fetch can't send reaches no endpoint and fails as MethodNotForwarded naming it.",
    authority:
      "docs/design.md, \"Reaching a port at the provider\" (the client's headers and cookies, minus sbx's; the endpoint's headers and cookies; a path starting with // stays a path at the provider's origin; a request from the preview's own pages goes without Origin and the Sec-Fetch-* headers) and \"No relay in the VM\" (X-Forwarded-Host, -Proto); AGENTS.md (\"adds the endpoint's credentials and keeps them from the client\"); RFC 9110 §7.6.1 (hop-by-hop fields); RFC 9112 §3.2.2 (a target in absolute form); PreviewProxy.ts's REQUEST_INIT and NEVER_CACHED (\"The app's redirects reach the client as the app sent them, and nothing is kept on the way\"; a tunnel's hostname is in the Worker's zone, whose cache would keep a dev server's files).",
    limits:
      "Effect's tracing headers (traceparent, tracestate, b3) are left out. Header fields a Connection header names are not generated. TRACE is not generated: a web Request refuses it.",
  },
  histories,
  model: (proxyHistory) => model(proxyHistory),
  reached: (_proxyHistory, _trace, expected) => expected.states,
  driver: freshDriverOf("http"),
  check: (_proxyHistory, observations, expected) =>
    differs(
      "upstream",
      "upstream request",
      observed(observations, "upstream"),
      expected.upstream,
    ) ?? pass,
  calibrations: [
    {
      name: "the client's x-api-key forwarded",
      law: "upstream request",
      history: { constructed: "sbx's cookie, x-api-key and the endpoint's cookie from the client" },
      corrupt: (trace) =>
        changeObservation(trace, "upstream", (upstream) => ({
          ...upstream,
          headers: { ...Object(upstream.headers), [OWN_HEADER]: "personal-key" },
        })),
    },
    {
      name: "a path that chose the host",
      law: "upstream request",
      history: { constructed: "a path starting with //" },
      corrupt: (trace) =>
        changeObservation(trace, "upstream", (upstream) => ({
          ...upstream,
          url: "https://elsewhere.test/x",
        })),
    },
  ],
});

oracleProperty({
  id: "preview/client-response",
  owns: ["apps/server/src/preview/PreviewProxy.ts"],
  law: {
    statement:
      "For every answer of the app's, the client gets its status, reason phrase, body and headers, minus framing headers and any header named like one of the endpoint's in any case, adding none; a Location whose origin is the endpoint's or the port's on localhost names the preview's origin with the same path, query and fragment, and any other Location is as the app sent it; the cookie jar a browser builds from the client's Set-Cookies is the one the app's would build without sbx's cookie, the endpoint's cookies and any Domain; the port's answer for telling a closed port is the status and, for a 502, the body; an endpoint that doesn't answer is PortUnreachable.",
    authority:
      "docs/design.md, \"Reaching a port at the provider\" (anything else ─▶ the client, without the endpoint's headers and cookies; a Location to the provider's address comes back as the preview's; the app's Set-Cookie for sbx's cookie or the endpoint's is dropped, and so is a response header named like one of the endpoint's; every other cookie loses its Domain) and \"A tunnel per sandbox\" (a redirect to localhost:<port> comes back as the preview's address); PreviewProxy.ts's PortAnswer (a 502 read whole, for isPortClosed); RFC 9110 §5.1 (field names are case-insensitive), §8.3 (a recipient without Content-Type may sniff, so a proxy adding one changes the answer); RFC 6454 §4 (an origin is scheme, host and port, compared without case); RFC 6265 §5.2–5.3 (how a browser reads Set-Cookie); RFC 9112 §4 (the reason phrase is the server's, passed on by an intermediary).",
    limits:
      "Cookie attributes are RFC 6265's with valid values. Bodies are small and whole; streaming is not timed. A Location is compared by its parsed origin, path, query and fragment, so either spelling of an empty path passes.",
  },
  histories,
  model: (proxyHistory) => model(proxyHistory),
  reached: (_proxyHistory, _trace, expected) => expected.states,
  driver: freshDriverOf("http"),
  check: (_proxyHistory, observations, expected) =>
    differs("response", "client response", observed(observations, "response"), expected.response) ??
    pass,
  calibrations: [
    {
      name: "the endpoint's header reaches the client",
      law: "client response",
      history: { constructed: "the app echoes the endpoint's header as written" },
      corrupt: (trace) =>
        changeObservation(trace, "response", (response) => ({
          ...response,
          headers: { ...Object(response.headers), "e2b-traffic-access-token": "secret-e2b" },
        })),
    },
    {
      name: "a redirect left at the endpoint",
      law: "client response",
      history: { constructed: "a redirect to the port on localhost" },
      corrupt: (trace) =>
        changeObservation(trace, "response", (response) => ({
          ...response,
          location: { origin: ENDPOINT_ORIGIN, rest: "/a/b?c=1" },
        })),
    },
  ],
});

oracleProperty({
  id: "preview/probe",
  owns: ["apps/server/src/preview/PreviewProxy.ts"],
  law: {
    statement:
      "For every port endpoint and path, the readiness probe sends a GET of that path at the endpoint's origin with exactly the endpoint's headers and cookies and nothing of any client's, redirects not followed and nothing cached, and reports the port's status and, for a 502, its body; an endpoint that doesn't answer is PortUnreachable.",
    authority:
      'PreviewProxy.ts\'s probe ("How the port answers a GET of `path`: what a waiting page polls for. Only its status and a 502\'s body … matter"); docs/design.md, "Reaching a port at the provider" (isPortClosed reads the status and, for a 502, the body; the endpoint\'s headers and cookies let sbx in) and "Previews" (the waiting page polls whether the port is up).',
    limits:
      "The probe's five-second deadline is not timed: the fake endpoint answers at once or fails at once.",
  },
  histories,
  model: (proxyHistory) => model(proxyHistory),
  reached: (_proxyHistory, _trace, expected) => expected.states,
  driver: freshDriverOf("probe"),
  check: (_proxyHistory, observations, expected) =>
    differs("probe", "probe", observed(observations, "probe"), expected.probe) ?? pass,
  calibrations: [
    {
      name: "the probe carries a client's cookie",
      law: "probe",
      history: { constructed: "sbx's cookie, x-api-key and the endpoint's cookie from the client" },
      corrupt: (trace) =>
        changeObservation(trace, "probe", (probe) => ({
          ...probe,
          request: {
            ...Object(probe.request),
            headers: { cookie: `${OWN_COOKIE}=sealed; _port_auth=secret-port` },
          },
        })),
    },
    {
      name: "an unreachable endpoint reported as an answer",
      law: "probe",
      history: { constructed: "an endpoint that doesn't answer" },
      corrupt: (trace) =>
        changeObservation(trace, "probe", (probe) => ({
          ...probe,
          answer: { status: 502, body: "" },
        })),
    },
  ],
});

oracleProperty({
  id: "preview/websocket-request",
  owns: ["apps/server/src/preview/PreviewProxy.ts", "apps/server/src/http/webSockets.ts"],
  law: {
    statement:
      "For every WebSocket upgrade, sbx opens the app's WebSocket at the endpoint first, at ws(s):// of the endpoint's origin with the client's path, with the same headers an HTTP request of the client's would carry upstream plus the client's subprotocols as one list; and when the endpoint refuses, the upgrade fails as PortUnreachable without the client's WebSocket being accepted.",
    authority:
      'PreviewProxy.ts\'s forwardWebSocket ("Opens the app\'s WebSocket at the endpoint first, so a port that refuses it is answered like any request"); docs/design.md, "Previews" (WebSockets carried end to end with the subprotocol the client asked for) and "Reaching a port at the provider" (ws(s)://<provider origin><path>, the client\'s headers and cookies minus sbx\'s, plus the endpoint\'s); RFC 6455 §4.1 and §11.3.4 (Sec-WebSocket-Protocol is a comma-separated list).',
    limits:
      "Only the open is driven: the fake endpoint refuses every WebSocket, so frames, closes and the subprotocol the app chooses are not checked here.",
  },
  histories,
  model: (proxyHistory) => model(proxyHistory),
  reached: (_proxyHistory, _trace, expected) => expected.states,
  driver: freshDriverOf("webSocket"),
  check: (_proxyHistory, observations, expected) =>
    differs(
      "webSocket",
      "WebSocket open",
      observed(observations, "webSocket"),
      expected.webSocket,
    ) ?? pass,
  calibrations: [
    {
      name: "the subprotocols dropped",
      law: "WebSocket open",
      history: { constructed: "a WebSocket that asks for subprotocols" },
      corrupt: (trace) =>
        changeObservation(trace, "webSocket", (webSocket) => {
          const opened = Object(webSocket.opened);
          const headers = { ...Object(opened.headers) };
          delete headers["sec-websocket-protocol"];
          return { ...webSocket, opened: { ...opened, headers } };
        }),
    },
    {
      name: "the WebSocket opened at another host",
      law: "WebSocket open",
      history: { constructed: "a path starting with //" },
      corrupt: (trace) =>
        changeObservation(trace, "webSocket", (webSocket) => ({
          ...webSocket,
          opened: { ...Object(webSocket.opened), url: "wss://elsewhere.test/x" },
        })),
    },
  ],
});
