/**
 * The model, the histories and the driver of the preview proxy's oracle
 * (`preview-proxy.oracle.test.ts`), apart so a probe can run them. It registers no tests.
 */
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { WorkerWebSockets } from "@sbx/server/http/webSockets";

import { cookieJarOf, type CookieJarEntry } from "./cookieJarOf.ts";
import { loadedOrCrash } from "./loadedOrCrash.ts";

export const PREVIEW_ORIGIN = "https://web-01kd6h8w3nf2t4m5q7r9s0v1x2.preview.test";
export const ENDPOINT_ORIGIN = "https://3000-vm7.provider.test";
export const PORT = 3000;
export const OWN_COOKIE = "__Host-sbx_preview";
export const OWN_HEADER = "x-api-key";
/** Effect's HTTP client adds these for tracing: a limit, left out on both sides. */
const TRACE_HEADERS = new Set(["traceparent", "tracestate", "b3"]);

/** Every value a header or cookie takes: the ones whose meaning the laws decide, and plain words. */
const VALUES = [
  "v1",
  "abc",
  "7",
  "sealed",
  "forged",
  "personal-key",
  "keep-alive",
  "close",
  "h2c",
  "trailers",
  "cors",
  "10.0.0.1",
  "text/plain",
  PREVIEW_ORIGIN,
  "https://elsewhere.test",
  "null",
  "same-origin",
  "cross-site",
  "same-site",
  "none",
  "vite-hmr ,, v2",
] as const;
const anyValue = fc.constantFrom(...VALUES);
/** The endpoint's credentials, which must never reach the client. */
const SECRETS = ["secret-bearer", "secret-e2b", "secret-d", "secret-port", "secret-modal"] as const;
const token = fc.constantFrom(
  "v1",
  "abc",
  "7",
  "forged",
  "secret-bearer",
  "secret-e2b",
  "text/plain",
);

/** Names a client may send, by what sbx owes them. */
const CLIENT_HEADER_NAMES = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "host",
  "x-api-key",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-for",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "origin",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
  "referer",
  "accept",
  "user-agent",
  "authorization",
  "content-type",
  "if-none-match",
  "x-app-a",
  "x-app-b",
  "e2b-traffic-access-token",
  "x-daytona-preview-token",
] as const;

const CLIENT_COOKIE_NAMES = [OWN_COOKIE, "_port_auth", "_modal_connect_token", "app", "theme", ""];
const ENDPOINT_HEADER_NAMES = [
  "authorization",
  "Authorization",
  "e2b-traffic-access-token",
  "X-Daytona-Preview-Token",
  "x-daytona-skip-preview-warning",
];
const ENDPOINT_COOKIE_NAMES = ["_port_auth", "_modal_connect_token"];

const RESPONSE_HEADER_NAMES = [
  "content-type",
  "x-app-r",
  "cache-control",
  "etag",
  "vary",
  "connection",
  "keep-alive",
  "content-encoding",
  "content-length",
  "authorization",
  "Authorization",
  "AUTHORIZATION",
  "E2B-Traffic-Access-Token",
  "x-daytona-preview-token",
];

const PATHS = [
  "/",
  "/a",
  "/a/b?c=1&d=2",
  "//elsewhere.test/x",
  "/%2F%2Felsewhere.test",
  "/@elsewhere.test/x",
  "/a?next=https://elsewhere.test",
  "/.sbx-not-sbx",
  "/s?flag",
  "/s?x=1;y=2",
  "/s?q=a%20b",
  "/s?%zz",
  "/callback?code=a/b&state=x=y",
];

/** A target in absolute form (RFC 9112 §3.2.2), which only the path of may reach the endpoint. */
const ABSOLUTE_TARGETS = ["https://elsewhere.test/steal?x=1", "http://3000-vm7.provider.test/b"];

const appLocation = fc.oneof(
  fc.record({
    kind: fc.constant("endpoint" as const),
    origin: fc.constantFrom(
      ENDPOINT_ORIGIN,
      "HTTPS://3000-VM7.Provider.Test",
      `${ENDPOINT_ORIGIN}:443`,
      `http://localhost:${PORT}`,
      `https://localhost:${PORT}`,
      `http://127.0.0.1:${PORT}`,
    ),
    rest: fc.constantFrom("", "/", "/next", "/a/b?c=1", "?step=2", "#top", "/x#y"),
  }),
  fc.record({
    kind: fc.constant("elsewhere" as const),
    value: fc.constantFrom(
      "https://elsewhere.test/x",
      "/relative",
      "relative/path",
      `${ENDPOINT_ORIGIN}.elsewhere.test/x`,
      `${ENDPOINT_ORIGIN}evil/x`,
      `http://localhost:${PORT + 1}/x`,
      `${ENDPOINT_ORIGIN.replace("https", "http")}/x`,
    ),
  }),
);
type LocationSpec = typeof appLocation extends fc.Arbitrary<infer Spec> ? Spec : never;

const setCookie = fc.record({
  name: fc.constantFrom(OWN_COOKIE, "_port_auth", "_modal_connect_token", "app", "session"),
  value: token,
  attributes: fc.uniqueArray(
    fc.constantFrom(
      "Path=/",
      "Path=/a",
      "Domain=preview.test",
      "domain=.preview.test",
      " DOMAIN = preview.test",
      "Secure",
      "HttpOnly",
      "SameSite=Lax",
      "SameSite=None",
      "Max-Age=60",
      "Max-Age=0",
      "Expires=Wed, 21 Oct 2026 07:28:00 GMT",
    ),
    { maxLength: 4 },
  ),
});
type SetCookieSpec = typeof setCookie extends fc.Arbitrary<infer Spec> ? Spec : never;

const uniqueByName = (arbitrary: fc.Arbitrary<[string, string]>, maxLength: number) =>
  fc.uniqueArray(arbitrary, { maxLength, selector: ([name]) => name.toLowerCase() });

export const proxyHistories = fc.record({
  method: fc.constantFrom("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND"),
  path: fc.constantFrom(...PATHS),
  absoluteTarget: fc.option(fc.constantFrom(...ABSOLUTE_TARGETS), { freq: 8 }),
  clientHeaders: uniqueByName(fc.tuple(fc.constantFrom(...CLIENT_HEADER_NAMES), anyValue), 12),
  clientCookies: uniqueByName(fc.tuple(fc.constantFrom(...CLIENT_COOKIE_NAMES), anyValue), 6),
  remoteAddress: fc.option(fc.constantFrom("198.51.100.7", "2001:db8::1")),
  endpointHeaders: uniqueByName(
    fc.tuple(fc.constantFrom(...ENDPOINT_HEADER_NAMES), fc.constantFrom(...SECRETS)),
    2,
  ),
  endpointCookies: uniqueByName(
    fc.tuple(fc.constantFrom(...ENDPOINT_COOKIE_NAMES), fc.constantFrom(...SECRETS)),
    2,
  ),
  status: fc.constantFrom(200, 201, 204, 301, 302, 304, 401, 404, 500, 502),
  // A name may repeat (`Vary`, `Link`), and a value may name the endpoint, which only a Location's
  // names the preview in place of.
  responseHeaders: fc.array(
    fc.tuple(
      fc.constantFrom(...RESPONSE_HEADER_NAMES),
      fc.oneof(token, fc.constant(`${ENDPOINT_ORIGIN}/x`)),
    ),
    { maxLength: 6 },
  ),
  location: fc.option(appLocation),
  setCookies: fc.array(setCookie, { maxLength: 4 }),
  body: fc.constantFrom("app body", "Port closed", "upstream unavailable", ""),
  endpoint: fc.constantFrom("answers", "answers", "answers", "is unreachable"),
});
export type ProxyHistory =
  typeof proxyHistories extends fc.Arbitrary<infer History> ? History : never;

// ---------------------------------------------------------------------------------------------
// The model: what each side owes, from the history alone.

/** One connection's own headers (RFC 9110 §7.6.1), the endpoint's Host, and sbx's own. */
const NEVER_FORWARDED = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "host",
  "cookie",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "x-forwarded-host",
  "x-forwarded-proto",
  OWN_HEADER,
]);
const BROWSER_SAME_ORIGIN = new Set([
  "origin",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
]);
/** `fetch` decodes and re-frames a body, so these no longer describe what the client gets. */
const FRAMING = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
]);

const hasBody = (method: string) => method !== "GET" && method !== "HEAD";
/** `fetch` gives these answers no body. */
const answersWithBody = (proxyHistory: ProxyHistory) =>
  proxyHistory.method !== "HEAD" && ![204, 205, 304].includes(proxyHistory.status);
const requestBodyOf = (proxyHistory: ProxyHistory) => {
  if (!hasBody(proxyHistory.method)) return "";
  return `payload for ${proxyHistory.path}`;
};

/** A browser sends a nameless cookie as its value alone. */
const cookiePairOf = ([name, cookieValue]: readonly [string, string]) => {
  if (name === "") return cookieValue;
  return `${name}=${cookieValue}`;
};

const clientCookieHeaderOf = (proxyHistory: ProxyHistory) =>
  proxyHistory.clientCookies.map(cookiePairOf).join("; ");

/** The path the request names, as a Worker's request carries it. */
const targetPathOf = (proxyHistory: ProxyHistory) => {
  const target = new URL(proxyHistory.absoluteTarget ?? `${PREVIEW_ORIGIN}${proxyHistory.path}`);
  return `${target.pathname}${target.search}`;
};

const locationValueOf = (locationSpec: LocationSpec) => {
  if (locationSpec.kind === "endpoint") return `${locationSpec.origin}${locationSpec.rest}`;
  return locationSpec.value;
};

const setCookieOf = (setCookieSpec: SetCookieSpec) =>
  [`${setCookieSpec.name}=${setCookieSpec.value}`, ...setCookieSpec.attributes].join("; ");

/** What the request asks of `fetch` beyond the request itself. */
export type FetchOptions = {
  readonly redirect: string | null;
  readonly cacheTtlByStatus: Readonly<Record<string, number>> | null;
};

type UpstreamSeen = {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly fetchOptions: FetchOptions;
};

type LocationSeen = {
  readonly origin: string;
  readonly rest: string;
};

type ResponseSeen = {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly location: string | LocationSeen | null;
  readonly cookieJar: ReadonlyArray<CookieJarEntry>;
  readonly body: string;
  readonly portAnswer: { readonly status: number; readonly body: string };
};

/** A call that failed: its error's tag, and the method a refused one names. */
type Failure = {
  readonly failed: string;
  readonly method?: string;
};

type WebSocketOpened = {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
};

/** What the endpoint was asked to open, and how the upgrade ended when the endpoint refused. */
type WebSocketSeen = {
  readonly opened: WebSocketOpened;
  readonly outcome: Failure;
};

export type Expected = {
  readonly upstream: UpstreamSeen | null;
  readonly response: ResponseSeen | Failure;
  readonly probe: {
    readonly request: UpstreamSeen;
    readonly answer: ResponseSeen["portAnswer"] | Failure;
  };
  readonly webSocket: WebSocketSeen;
  readonly states: ReadonlyArray<string>;
};

/** The methods `fetch` sends; any other is refused before anything is sent (RFC 9110 §9.1). */
const FETCH_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** The client's WebSocket subprotocols, as one list (RFC 6455 §11.3.4). */
const protocolsOf = (proxyHistory: ProxyHistory) =>
  (new Map(proxyHistory.clientHeaders).get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter((protocol) => protocol !== "");

/** The app's addresses, whose Locations name the preview: the endpoint's, and the port on loopback. */
const APP_ORIGINS = new Set([
  ENDPOINT_ORIGIN,
  ...["http", "https"].flatMap((scheme) =>
    ["localhost", "127.0.0.1"].map((host) => `${scheme}://${host}:${PORT}`),
  ),
]);

/** A Location to compare: an app address's as its origin and the rest, any other as it is. */
const locationSeenOf = (locationValue: string): string | LocationSeen => {
  if (!URL.canParse(locationValue)) return locationValue;
  const parsed = new URL(locationValue);
  return { origin: parsed.origin, rest: `${parsed.pathname}${parsed.search}${parsed.hash}` };
};

const expectedLocationOf = (locationValue: string): string | LocationSeen => {
  const seen = locationSeenOf(locationValue);
  if (typeof seen === "string" || !APP_ORIGINS.has(seen.origin)) return seen;
  return { origin: PREVIEW_ORIGIN, rest: seen.rest };
};

/**
 * Redirects reach the client as the app sent them, and nothing is cached on the way: a tunnel's
 * host is in the Worker's own zone, whose cache would keep a dev server's files.
 */
const UPSTREAM_FETCH_OPTIONS: FetchOptions = {
  redirect: "manual",
  cacheTtlByStatus: { "100-599": -1 },
};

/** The app's reason phrase, which the client gets as the app sent it. */
const REASON_PHRASE = "App Says";

export const model = (proxyHistory: ProxyHistory): Expected => {
  const states = new Set<string>();
  const endpointHeaderNames = new Set(
    proxyHistory.endpointHeaders.map(([name]) => name.toLowerCase()),
  );
  const endpointCookieNames = new Set(proxyHistory.endpointCookies.map(([name]) => name));

  const clientHeaders = new Map(proxyHistory.clientHeaders);
  const fromPreview =
    clientHeaders.get("origin") === PREVIEW_ORIGIN ||
    clientHeaders.get("sec-fetch-site") === "same-origin";
  if (fromPreview) states.add("a request from the preview's own pages");
  else if (clientHeaders.has("origin") || clientHeaders.has("sec-fetch-site"))
    states.add("a request from another site");
  const upstreamHeaders: Record<string, string> = {};
  for (const [name, headerValue] of proxyHistory.clientHeaders) {
    if (NEVER_FORWARDED.has(name)) continue;
    if (fromPreview && BROWSER_SAME_ORIGIN.has(name)) continue;
    upstreamHeaders[name] = headerValue;
  }
  upstreamHeaders["x-forwarded-host"] = new URL(PREVIEW_ORIGIN).host;
  upstreamHeaders["x-forwarded-proto"] = "https";
  if (proxyHistory.remoteAddress !== null) {
    states.add("the client's address is known");
    const forwardedFor = clientHeaders.get("x-forwarded-for");
    upstreamHeaders["x-forwarded-for"] = proxyHistory.remoteAddress;
    if (forwardedFor !== undefined)
      upstreamHeaders["x-forwarded-for"] = `${forwardedFor}, ${proxyHistory.remoteAddress}`;
  }
  for (const [name, secret] of proxyHistory.endpointHeaders) {
    if (upstreamHeaders[name.toLowerCase()] !== undefined)
      states.add("a client header named like the endpoint's");
    upstreamHeaders[name.toLowerCase()] = secret;
  }
  const keptClientCookies = proxyHistory.clientCookies.filter(([name]) => {
    if (name === OWN_COOKIE) states.add("sbx's cookie from the client");
    if (endpointCookieNames.has(name)) states.add("a client cookie named like the endpoint's");
    return name !== OWN_COOKIE && !endpointCookieNames.has(name);
  });
  const cookies = [
    ...keptClientCookies.map(cookiePairOf),
    ...proxyHistory.endpointCookies.map(cookiePairOf),
  ];
  if (cookies.length > 0) upstreamHeaders.cookie = cookies.join("; ");
  if (proxyHistory.path.startsWith("//")) states.add("a path starting with //");
  if (proxyHistory.absoluteTarget !== null) states.add("a target in absolute form");

  // What the app answered, entered only when its answer reaches the proxy.
  const answerStates = new Set<string>();
  const responseHeaders: Record<string, string> = {};
  for (const [name, headerValue] of proxyHistory.responseHeaders) {
    const lowercaseName = name.toLowerCase();
    if (FRAMING.has(lowercaseName)) continue;
    if (endpointHeaderNames.has(lowercaseName)) {
      if (!proxyHistory.endpointHeaders.some(([endpointName]) => endpointName === lowercaseName))
        answerStates.add("the app answers an endpoint header in another case");
      else answerStates.add("the app answers an endpoint header");
      continue;
    }
    const earlier = responseHeaders[lowercaseName];
    if (earlier !== undefined) {
      answerStates.add("the app repeats a header");
      responseHeaders[lowercaseName] = `${earlier}, ${headerValue}`;
      continue;
    }
    if (headerValue.startsWith(ENDPOINT_ORIGIN))
      answerStates.add("the app names the endpoint in a header other than Location");
    responseHeaders[lowercaseName] = headerValue;
  }
  const withBody = answersWithBody(proxyHistory);
  if (
    withBody &&
    !proxyHistory.responseHeaders.some(([name]) => name.toLowerCase() === "content-type")
  )
    answerStates.add("the app answers a body without a content type");

  let expectedLocation: string | LocationSeen | null = null;
  if (proxyHistory.location !== null) {
    expectedLocation = expectedLocationOf(locationValueOf(proxyHistory.location));
    if (proxyHistory.location.kind === "endpoint") {
      answerStates.add("a Location at the app's address");
      if (!proxyHistory.location.rest.startsWith("/") && proxyHistory.location.rest !== "")
        answerStates.add("a Location at the app's address with no path");
      if (
        proxyHistory.location.origin !== ENDPOINT_ORIGIN &&
        !proxyHistory.location.origin.includes("localhost") &&
        !proxyHistory.location.origin.includes("127.0.0.1")
      )
        answerStates.add("a Location at the endpoint, written another way");
    }
  }

  const keptSetCookies = proxyHistory.setCookies.flatMap((setCookieSpec) => {
    if (setCookieSpec.name === OWN_COOKIE) {
      answerStates.add("the app sets sbx's cookie");
      return [];
    }
    if (endpointCookieNames.has(setCookieSpec.name)) {
      answerStates.add("the app sets the endpoint's cookie");
      return [];
    }
    const attributes = setCookieSpec.attributes.filter(
      (attribute) => attribute.trim().split("=")[0]?.trim().toLowerCase() !== "domain",
    );
    if (attributes.length !== setCookieSpec.attributes.length)
      answerStates.add("the app sets a Domain cookie");
    return [setCookieOf({ ...setCookieSpec, attributes })];
  });
  let responseBody = "";
  if (withBody) responseBody = proxyHistory.body;
  let portAnswerBody = "";
  if (proxyHistory.status === 502) {
    answerStates.add("a 502 answer");
    portAnswerBody = responseBody;
  }
  const upstream = {
    url: `${ENDPOINT_ORIGIN}${targetPathOf(proxyHistory)}`,
    method: proxyHistory.method,
    headers: upstreamHeaders,
    body: requestBodyOf(proxyHistory),
    fetchOptions: UPSTREAM_FETCH_OPTIONS,
  };
  const portAnswer = { status: proxyHistory.status, body: portAnswerBody };
  const unreachable = proxyHistory.endpoint === "is unreachable";
  const webSocketHeaders = { ...upstreamHeaders };
  if (protocolsOf(proxyHistory).length > 0) {
    states.add("a WebSocket that asks for subprotocols");
    webSocketHeaders["sec-websocket-protocol"] = protocolsOf(proxyHistory).join(", ");
  }
  // The readiness probe sends only the endpoint's credentials: nothing of any client.
  const probeHeaders: Record<string, string> = {};
  for (const [name, secret] of proxyHistory.endpointHeaders)
    probeHeaders[name.toLowerCase()] = secret;
  if (proxyHistory.endpointCookies.length > 0)
    probeHeaders.cookie = proxyHistory.endpointCookies.map(cookiePairOf).join("; ");
  const probePath = new URL(`${PREVIEW_ORIGIN}${proxyHistory.path}`);
  let probeAnswer: Expected["probe"]["answer"] = portAnswer;
  if (unreachable) probeAnswer = { failed: "PortUnreachable" };
  const probe = {
    request: {
      url: `${ENDPOINT_ORIGIN}${probePath.pathname}${probePath.search}`,
      method: "GET",
      headers: probeHeaders,
      body: "",
      fetchOptions: UPSTREAM_FETCH_OPTIONS,
    },
    answer: probeAnswer,
  };
  // The driver's endpoint refuses every WebSocket, so the upgrade ends as a port that didn't answer.
  const webSocket = {
    opened: {
      url: `${ENDPOINT_ORIGIN.replace("https", "wss")}${targetPathOf(proxyHistory)}`,
      headers: webSocketHeaders,
    },
    outcome: { failed: "PortUnreachable" },
  };
  if (!FETCH_METHODS.has(proxyHistory.method)) {
    states.add("a method fetch can't send");
    return {
      upstream: null,
      response: { failed: "MethodNotForwarded", method: proxyHistory.method },
      probe,
      webSocket,
      states: [...states],
    };
  }
  if (unreachable) {
    states.add("an endpoint that doesn't answer");
    return {
      upstream,
      response: { failed: "PortUnreachable" },
      probe,
      webSocket,
      states: [...states],
    };
  }
  return {
    upstream,
    response: {
      status: proxyHistory.status,
      statusText: REASON_PHRASE,
      headers: responseHeaders,
      location: expectedLocation,
      cookieJar: cookieJarOf(
        keptSetCookies,
        new URL(`${PREVIEW_ORIGIN}${targetPathOf(proxyHistory)}`).pathname,
      ),
      body: responseBody,
      portAnswer,
    },
    probe,
    webSocket,
    states: [...states, ...answerStates],
  };
};

// ---------------------------------------------------------------------------------------------
// The driver: the real proxy, a client that answers as `fetch` would.

/** What a request asks of `fetch` beyond the request itself, read without trusting its shape. */
const fetchOptionsOf = (requestInit: globalThis.RequestInit): FetchOptions => {
  const cf = Reflect.get(requestInit, "cf");
  let cacheTtlByStatus = null;
  if (CloudflareCacheShape(cf)) cacheTtlByStatus = { ...cf.cacheTtlByStatus };
  return { redirect: requestInit.redirect ?? null, cacheTtlByStatus };
};
const CloudflareCacheShape = Schema.is(
  Schema.Struct({ cacheTtlByStatus: Schema.Record(Schema.String, Schema.Finite) }),
);

/** The URL `fetch` is asked for, whichever form it is given in. */
const urlOf = (input: string | URL | Request) => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

/** `fetch`'s own helper, which the endpoint never needs. */
const preconnect = () => undefined;

const withoutTrace = (headers: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !TRACE_HEADERS.has(name)));

const appResponseOf = (proxyHistory: ProxyHistory) => {
  const headers = new Headers();
  for (const [name, value] of proxyHistory.responseHeaders) headers.append(name, value);
  if (proxyHistory.location !== null)
    headers.set("location", locationValueOf(proxyHistory.location));
  for (const setCookieSpec of proxyHistory.setCookies)
    headers.append("set-cookie", setCookieOf(setCookieSpec));
  let body: ReadableStream<Uint8Array> | null = null;
  if (answersWithBody(proxyHistory)) {
    const bytes = new TextEncoder().encode(proxyHistory.body);
    body = new ReadableStream({
      start: (controller) => {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }
  return new Response(body, { status: proxyHistory.status, statusText: REASON_PHRASE, headers });
};

const responseSeenOf = async (forwardedResponse: HttpServerResponse.HttpServerResponse) => {
  const webResponse = HttpServerResponse.toWeb(forwardedResponse);
  const headers: Record<string, string> = {};
  for (const [name, headerValue] of webResponse.headers) {
    if (name === "set-cookie" || name === "location") continue;
    headers[name] = headerValue;
  }
  const locationValue = webResponse.headers.get("location");
  let location: string | LocationSeen | null = null;
  if (locationValue !== null) location = locationSeenOf(locationValue);
  return {
    status: webResponse.status,
    statusText: webResponse.statusText,
    headers,
    location,
    setCookies: webResponse.headers.getSetCookie(),
    body: await webResponse.text(),
  };
};

/** Bytes, so the request carries no Content-Type the history didn't give it. */
const requestBytesOf = (proxyHistory: ProxyHistory) => {
  if (!hasBody(proxyHistory.method)) return null;
  return new TextEncoder().encode(requestBodyOf(proxyHistory));
};

/** A failed call as data: its error's tag, the method a refused one names, whether it says why. */
const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return null;
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isNone(error)) return { crashed: String(exit.cause) };
  if (MethodNotForwardedShape(error.value))
    return { failed: error.value._tag, method: error.value.method };
  if (PortUnreachableShape(error.value) && error.value.message !== "")
    return { failed: error.value._tag };
  return { crashed: String(exit.cause) };
};
const MethodNotForwardedShape = Schema.is(
  Schema.TaggedStruct("MethodNotForwarded", { method: Schema.String }),
);
const PortUnreachableShape = Schema.is(
  Schema.TaggedStruct("PortUnreachable", { message: Schema.String }),
);

const clientRequestOf = (
  proxyHistory: ProxyHistory,
  method: string,
  extraHeaders: ReadonlyArray<[string, string]>,
) => {
  const headers = new Headers([
    ...proxyHistory.clientHeaders.map(([name, headerValue]): [string, string] => [
      name,
      headerValue,
    ]),
    ...extraHeaders,
  ]);
  const cookie = clientCookieHeaderOf(proxyHistory);
  if (cookie !== "") headers.set("cookie", cookie);
  let body = null;
  if (method === proxyHistory.method) body = requestBytesOf(proxyHistory);
  let httpServerRequest = HttpServerRequest.fromWeb(
    new Request(`${PREVIEW_ORIGIN}${proxyHistory.path}`, { method, headers, body }),
  );
  if (proxyHistory.absoluteTarget !== null)
    httpServerRequest = httpServerRequest.modify({ url: proxyHistory.absoluteTarget });
  if (proxyHistory.remoteAddress !== null)
    httpServerRequest = httpServerRequest.modify({
      remoteAddress: Option.some(proxyHistory.remoteAddress),
    });
  return httpServerRequest;
};

/** What one law drives: the proxy's HTTP forwarding, its readiness probe, or a WebSocket's open. */
export type ProxyPart = "http" | "probe" | "webSocket";

const CHECKPOINTS = {
  http: ["upstream", "response"],
  probe: ["probe"],
  webSocket: ["webSocket"],
};

/**
 * Longer than any call of the real proxy against these fakes takes, which answer at once: a call
 * still running then is a hang, an observation the check rejects.
 */
const HANG_DEADLINE = Duration.seconds(1);

/**
 * Each law drives only its own call, so the code a law owns alone is reached only by that law's
 * histories, and a change to it meets that law's check first.
 */
export const driverOf =
  (proxyPart: ProxyPart) =>
  async (proxyHistory: ProxyHistory, observe: (checkpoint: string, value: unknown) => void) => {
    const loaded = await loadedOrCrash(() => import("@sbx/server/preview/PreviewProxy"));
    if ("crashed" in loaded) {
      for (const checkpoint of CHECKPOINTS[proxyPart]) observe(checkpoint, loaded);
      return;
    }
    const { ForwardedRequest, PreviewProxy } = loaded.modules;
    const sent: Array<UpstreamSeen> = [];
    // The endpoint, as the Worker's `fetch` reaches it: production's own client calls it.
    const endpointFetch = async (input: string | URL | Request, requestInit: RequestInit = {}) => {
      // As `fetch` does: a request it can't make, such as a GET with a body, is refused before
      // anything is sent.
      const endpointRequest = new Request(urlOf(input), requestInit);
      sent.push({
        url: urlOf(input),
        method: requestInit.method ?? "GET",
        headers: withoutTrace(Object.fromEntries(new Headers(requestInit.headers))),
        body: await endpointRequest.text(),
        fetchOptions: fetchOptionsOf(requestInit),
      });
      if (proxyHistory.endpoint === "is unreachable") throw new TypeError("fetch failed");
      return appResponseOf(proxyHistory);
    };
    const portEndpoint = {
      origin: Redacted.make(ENDPOINT_ORIGIN),
      headers: Object.fromEntries(
        proxyHistory.endpointHeaders.map(([name, secret]) => [name, Redacted.make(secret)]),
      ),
      cookies: Object.fromEntries(
        proxyHistory.endpointCookies.map(([name, secret]) => [name, Redacted.make(secret)]),
      ),
    };
    // Through its `make`, as Preview.ts builds it, which keeps only the fields the schema declares.
    const made = await loadedOrCrash(async () =>
      ForwardedRequest.make({
        portEndpoint,
        port: PORT,
        previewOrigin: PREVIEW_ORIGIN,
        ownCookies: [OWN_COOKIE],
        ownHeaders: [OWN_HEADER],
      }),
    );
    if ("crashed" in made) {
      for (const checkpoint of CHECKPOINTS[proxyPart]) observe(checkpoint, made);
      return;
    }
    const forwardedRequest = made.modules;
    const opened: Array<WebSocketOpened> = [];
    const webSocketUpgrades = {
      accept: () => {
        throw new Error("the endpoint refused, so the client's WebSocket is never accepted");
      },
      connect: (url: string, headers: Readonly<Record<string, string>>) => {
        opened.push({ url, headers: withoutTrace(headers) });
        return Promise.reject(new Error("connection refused"));
      },
    };
    const run = <A, E>(
      use: (previewProxy: Context.Service.Shape<typeof PreviewProxy>) => Effect.Effect<A, E>,
    ) =>
      Effect.runPromiseExit(
        Effect.flatMap(PreviewProxy, use).pipe(
          Effect.provideService(WorkerWebSockets, webSocketUpgrades),
          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the driver is this program's entry point
          Effect.provide(PreviewProxy.layer),
          Effect.provideService(
            FetchHttpClient.Fetch,
            Object.assign(endpointFetch, { preconnect }),
          ),
          Effect.timeout(HANG_DEADLINE),
        ),
      );

    if (proxyPart === "http") {
      const exit = await run((previewProxy) =>
        previewProxy.forwardHttp(
          clientRequestOf(proxyHistory, proxyHistory.method, []),
          forwardedRequest,
        ),
      );
      observe("upstream", sent[0] ?? null);
      observe("response", await responseObservationOf(exit, proxyHistory));
      return;
    }
    if (proxyPart === "probe") {
      const probed = await run((previewProxy) =>
        previewProxy.probe(portEndpoint, proxyHistory.path),
      );
      observe("probe", {
        request: sent[0] ?? null,
        answer:
          failureOf(probed) ??
          Exit.match(probed, {
            onFailure: () => null,
            onSuccess: (portAnswer) => ({ ...portAnswer }),
          }),
      });
      return;
    }
    const upgrade = await run((previewProxy) =>
      previewProxy.forwardWebSocket(
        clientRequestOf(proxyHistory, "GET", [
          ["upgrade", "websocket"],
          ["connection", "Upgrade"],
        ]),
        forwardedRequest,
      ),
    );
    observe("webSocket", { opened: opened[0] ?? null, outcome: failureOf(upgrade) });
  };

const responseObservationOf = async <E>(
  exit: Exit.Exit<
    {
      readonly portAnswer: { readonly status: number; readonly body: string };
      readonly forwardedResponse: HttpServerResponse.HttpServerResponse;
    },
    E
  >,
  proxyHistory: ProxyHistory,
) => {
  if (Exit.isFailure(exit)) return failureOf(exit);
  try {
    const { portAnswer, forwardedResponse } = exit.value;
    const seen = await responseSeenOf(forwardedResponse);
    return {
      status: seen.status,
      statusText: seen.statusText,
      headers: seen.headers,
      location: seen.location,
      cookieJar: cookieJarOf(
        seen.setCookies,
        new URL(`${PREVIEW_ORIGIN}${targetPathOf(proxyHistory)}`).pathname,
      ),
      body: seen.body,
      portAnswer: { status: portAnswer.status, body: portAnswer.body },
    };
  } catch (error) {
    // A mutant that breaks the answer is an observation the check rejects, not a crash.
    return { crashed: String(error) };
  }
};
