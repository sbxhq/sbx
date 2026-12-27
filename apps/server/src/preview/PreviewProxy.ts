import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpMethod from "effect/http/HttpMethod";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import { PortAnswer, PortEndpoint } from "../connection/provider/ProviderClient.ts";
import { acceptWebSocket, connectWebSocket, passFrames } from "../http/webSockets.ts";

/**
 * The provider's endpoint couldn't be reached, or broke off; asking for a new one may help.
 *
 * @public Exported Effects fail with it, so their declarations have to name it.
 */
export class PortUnreachable extends Schema.TaggedError<PortUnreachable>()("PortUnreachable", {
  message: Schema.String,
}) {}

/**
 * A request method `fetch` can't send; answered with 405.
 *
 * @public Exported Effects fail with it, so their declarations have to name it.
 */
export class MethodNotForwarded extends Schema.TaggedError<MethodNotForwarded>()(
  "MethodNotForwarded",
  { method: Schema.String },
) {}

/** What the client sent that sbx never forwards: one connection's own headers, and sbx's. */
const isDroppedRequestHeader = Schema.is(
  Schema.Literals([
    "host",
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "cookie",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-protocol",
    "x-forwarded-host",
    "x-forwarded-proto",
  ]),
);

/**
 * `fetch` decodes a compressed body, so its encoding and length no longer describe what is sent;
 * `set-cookie` is copied apart, one header per cookie.
 */
const isDroppedResponseHeader = Schema.is(
  Schema.Literals([
    "connection",
    "keep-alive",
    "transfer-encoding",
    "content-encoding",
    "content-length",
    "set-cookie",
  ]),
);

/** What a browser adds to a request from the preview's own pages, which a provider refuses. */
const SAME_ORIGIN_HEADERS = [
  "origin",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
];

const WEBSOCKET_OPEN_TIMEOUT = Duration.seconds(15);

const PROBE_TIMEOUT = Duration.seconds(5);

export const ForwardedRequest = Schema.Struct({
  portEndpoint: PortEndpoint,
  /** The app's port in the VM, which a redirect the app builds from `localhost` names. */
  port: Schema.Int,
  /** The preview's own origin, which the app's redirects to the endpoint's become. */
  previewOrigin: Schema.String,
  /** Cookies of sbx's own, never forwarded. */
  ownCookies: Schema.Array(Schema.String),
  /** Headers of sbx's own, never forwarded. */
  ownHeaders: Schema.Array(Schema.String),
});
export type ForwardedRequest = typeof ForwardedRequest.Type;

/** The client's cookies without sbx's or the provider's, then the endpoint's, as one header. */
const cookieHeaderOf = (
  clientCookie: string | undefined,
  ownCookies: ReadonlyArray<string>,
  providerCookies: PortEndpoint["cookies"],
) => {
  const clientCookies = (clientCookie ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => {
      if (cookie === "") return false;
      const name = cookie.slice(0, Math.max(cookie.indexOf("="), 0)).trim();
      return !ownCookies.includes(name) && !Object.hasOwn(providerCookies, name);
    });
  const endpointCookies = Object.entries(providerCookies).map(
    ([name, value]) => `${name}=${Redacted.value(value)}`,
  );
  return [...clientCookies, ...endpointCookies].join("; ");
};

const endpointHeadersOf = (portEndpoint: PortEndpoint) => {
  const endpointHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(portEndpoint.headers)) {
    endpointHeaders[name.toLowerCase()] = Redacted.value(value);
  }
  const cookie = cookieHeaderOf(undefined, [], portEndpoint.cookies);
  if (cookie !== "") endpointHeaders.cookie = cookie;
  return endpointHeaders;
};

/** The headers sent to the app: the client's, minus what sbx keeps, plus the endpoint's. */
const upstreamHeadersOf = (
  httpServerRequest: HttpServerRequest.HttpServerRequest,
  forwardedRequest: ForwardedRequest,
) => {
  const { portEndpoint, previewOrigin } = forwardedRequest;
  const upstreamHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(httpServerRequest.headers)) {
    if (isDroppedRequestHeader(name) || forwardedRequest.ownHeaders.includes(name)) continue;
    upstreamHeaders[name] = value;
  }
  // A provider may refuse a write or a WebSocket that carries a browser's Origin or any
  // Sec-Fetch-Site, `same-origin` included. A request from the preview's own pages goes without them, as a
  // non-browser client's does, and its Referer still names the preview; another site's keeps them,
  // so the provider or the app refuses it.
  const fromPreview =
    upstreamHeaders.origin === previewOrigin || upstreamHeaders["sec-fetch-site"] === "same-origin";
  if (fromPreview) {
    for (const name of SAME_ORIGIN_HEADERS) delete upstreamHeaders[name];
  }
  const previewUrl = new URL(previewOrigin);
  upstreamHeaders["x-forwarded-host"] = previewUrl.host;
  upstreamHeaders["x-forwarded-proto"] = previewUrl.protocol.replace(":", "");
  if (Option.isSome(httpServerRequest.remoteAddress)) {
    const forwardedFor = httpServerRequest.headers["x-forwarded-for"];
    let clientAddresses = httpServerRequest.remoteAddress.value;
    if (forwardedFor !== undefined) clientAddresses = `${forwardedFor}, ${clientAddresses}`;
    upstreamHeaders["x-forwarded-for"] = clientAddresses;
  }
  const headersWithEndpoint = { ...upstreamHeaders, ...endpointHeadersOf(portEndpoint) };
  const cookie = cookieHeaderOf(
    httpServerRequest.headers.cookie,
    forwardedRequest.ownCookies,
    portEndpoint.cookies,
  );
  if (cookie !== "") headersWithEndpoint.cookie = cookie;
  return headersWithEndpoint;
};

/** The URL at the endpoint: a path starting with `//` never chooses where its credentials go. */
const upstreamUrlOf = (portEndpoint: PortEndpoint, path: string) => {
  const origin = Redacted.value(portEndpoint.origin);
  if (path.startsWith("/")) return new URL(`${origin}${path}`);
  const { pathname, search } = new URL(path, origin);
  return new URL(`${origin}${pathname}${search}`);
};

/**
 * A redirect to the endpoint's own address is a redirect to the preview's, and so is one to the
 * port on `localhost`, the Host an app reached through a tunnel builds its own address from.
 */
const locationOf = (location: string, forwardedRequest: ForwardedRequest) => {
  // By origin, so `<endpoint>?step=2` and the endpoint's host in capitals are the app's address too.
  if (!URL.canParse(location)) return location;
  const target = new URL(location);
  const appOrigins = [
    new URL(Redacted.value(forwardedRequest.portEndpoint.origin)).origin,
    ...["http", "https"].flatMap((scheme) =>
      ["localhost", "127.0.0.1"].map((host) => `${scheme}://${host}:${forwardedRequest.port}`),
    ),
  ];
  if (!appOrigins.includes(target.origin)) return location;
  return `${forwardedRequest.previewOrigin}${target.pathname}${target.search}${target.hash}`;
};

/** The app's cookie, unless it would replace sbx's or the endpoint's. */
const isForwardedSetCookie = (setCookie: string, forwardedRequest: ForwardedRequest) => {
  const name = setCookie.slice(0, Math.max(setCookie.indexOf("="), 0)).trim();
  if (name === "") return false;
  return (
    !forwardedRequest.ownCookies.includes(name) &&
    !Object.hasOwn(forwardedRequest.portEndpoint.cookies, name)
  );
};

/**
 * The cookie without its `Domain`, so it stays on this preview's host. Every preview is a
 * subdomain of one preview domain, which browsers treat as one site until it is on the Public
 * Suffix List; a `Domain` cookie would reach every other preview.
 */
const hostOnlyCookieOf = (setCookie: string) =>
  setCookie
    .split(";")
    .filter((attribute, index) => index === 0 || !/^\s*domain\s*=/iu.test(attribute))
    .join(";");

/**
 * Workers' own fetch option, which the fetch types here don't know: a tunnel's hostname is in the
 * Worker's zone, whose cache would otherwise keep a dev server's files that say nothing of caching.
 */
const NEVER_CACHED = { cf: { cacheTtlByStatus: { "100-599": -1 } } };

/** The app's redirects reach the client as the app sent them, and nothing is kept on the way. */
const REQUEST_INIT: RequestInit = { redirect: "manual", ...NEVER_CACHED };

/** Carries a preview's HTTP and WebSockets to the app's port, through the provider's endpoint. */
export class PreviewProxy extends Context.Service<PreviewProxy>()(
  "@sbx/server/preview/PreviewProxy",
  {
    make: Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient;

      const forwardHttp = Effect.fn("PreviewProxy.forwardHttp")(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        forwardedRequest: ForwardedRequest,
      ) {
        const { method } = httpServerRequest;
        if (!HttpMethod.isHttpMethod(method) || method === "TRACE") {
          return yield* new MethodNotForwarded({ method });
        }
        // As text: given a URL, the client parses its query and writes it again, so `?flag` would
        // reach the app as `?flag=` and `a;b` as `a%3Bb`.
        let upstreamRequest = HttpClientRequest.make(method)(
          upstreamUrlOf(forwardedRequest.portEndpoint, httpServerRequest.url).href,
          { headers: upstreamHeadersOf(httpServerRequest, forwardedRequest) },
        );
        if (method !== "GET" && method !== "HEAD") {
          upstreamRequest = upstreamRequest.pipe(
            HttpClientRequest.bodyStream(httpServerRequest.stream, {
              contentType: httpServerRequest.headers["content-type"],
            }),
          );
          // A body stream is typed application/octet-stream unless told otherwise; the app gets the
          // client's request, which had none.
          if (httpServerRequest.headers["content-type"] === undefined) {
            upstreamRequest = HttpClientRequest.removeHeader(upstreamRequest, "content-type");
          }
        }
        const upstreamResponse = yield* httpClient.execute(upstreamRequest).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, REQUEST_INIT),
          Effect.mapError(
            () => new PortUnreachable({ message: "The port endpoint didn't answer." }),
          ),
        );
        const failedBody = yield* failedBodyOf(upstreamResponse);
        const portAnswer = PortAnswer.make({
          status: upstreamResponse.status,
          body: new TextDecoder().decode(failedBody ?? new Uint8Array()),
        });
        const webResponse = HttpClientResponse.toWeb(upstreamResponse);
        if (Option.isNone(webResponse)) {
          return yield* new PortUnreachable({ message: "The app's answer has no body." });
        }
        // A header name has no case, and a provider's client may write `Authorization`.
        const endpointHeaderNames = new Set(
          Object.keys(forwardedRequest.portEndpoint.headers).map((name) => name.toLowerCase()),
        );
        const responseHeaders = new globalThis.Headers();
        for (const [name, value] of webResponse.value.headers) {
          if (isDroppedResponseHeader(name)) continue;
          if (endpointHeaderNames.has(name)) continue;
          if (name === "location") {
            responseHeaders.set(name, locationOf(value, forwardedRequest));
            continue;
          }
          responseHeaders.append(name, value);
        }
        for (const setCookie of webResponse.value.headers.getSetCookie()) {
          if (isForwardedSetCookie(setCookie, forwardedRequest)) {
            responseHeaders.append("set-cookie", hostOnlyCookieOf(setCookie));
          }
        }
        // Raw, so an answer without a Content-Type reaches the client without one, not as a download.
        const forwardedResponse = HttpServerResponse.fromWeb(
          new Response(failedBody ?? webResponse.value.body, {
            status: webResponse.value.status,
            statusText: webResponse.value.statusText,
            headers: responseHeaders,
          }),
          { raw: true },
        );
        return { portAnswer, forwardedResponse };
      });

      /**
       * Opens the app's WebSocket at the endpoint first, so a port that refuses it is answered like
       * any request; then accepts the client's and passes every frame, text or binary, and the close.
       */
      const forwardWebSocket = Effect.fn("PreviewProxy.forwardWebSocket")(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        forwardedRequest: ForwardedRequest,
      ) {
        const upstreamUrl = upstreamUrlOf(forwardedRequest.portEndpoint, httpServerRequest.url);
        upstreamUrl.protocol = upstreamUrl.protocol.replace("http", "ws");
        const protocols = (httpServerRequest.headers["sec-websocket-protocol"] ?? "")
          .split(",")
          .map((protocol) => protocol.trim())
          .filter((protocol) => protocol !== "");
        const headers: Record<string, string> = upstreamHeadersOf(
          httpServerRequest,
          forwardedRequest,
        );
        if (protocols.length > 0) headers["sec-websocket-protocol"] = protocols.join(", ");
        const upstream = yield* connectWebSocket(upstreamUrl.href, {
          headers,
          openTimeout: WEBSOCKET_OPEN_TIMEOUT,
        }).pipe(
          Effect.mapError((socketError) => new PortUnreachable({ message: socketError.message })),
        );
        const upstreamReader = yield* upstream.socket.reader.pipe(
          Effect.mapError((socketError) => new PortUnreachable({ message: socketError.message })),
        );
        const upstreamWriter = yield* upstream.socket.writer;
        const clientSocket = yield* acceptWebSocket(upstream.protocol);
        const clientReader = yield* clientSocket.reader.pipe(Effect.orDie);
        const clientWriter = yield* clientSocket.writer;
        yield* Effect.raceFirst(
          passFrames(upstreamReader, clientWriter),
          passFrames(clientReader, upstreamWriter),
        );
        // The client's WebSocket stays open until it is closed; one already closed takes no notice.
        yield* clientWriter.write(new Socket.CloseEvent(1001)).pipe(Effect.ignore);
      }, Effect.scoped);

      /**
       * How the port answers a GET of `path`: what a waiting page polls for. Only its status and a
       * 502's body (the provider's own answer for a closed port) matter, so an app's body is never
       * read.
       */
      const probe = Effect.fn("PreviewProxy.probe")(function* (
        portEndpoint: PortEndpoint,
        path: string,
      ) {
        const probeResponse = yield* httpClient
          .execute(
            HttpClientRequest.get(upstreamUrlOf(portEndpoint, path).href, {
              headers: endpointHeadersOf(portEndpoint),
            }),
          )
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, REQUEST_INIT),
            Effect.timeout(PROBE_TIMEOUT),
            Effect.mapError(() => new PortUnreachable({ message: "The port didn't answer." })),
          );
        const failedBody = yield* failedBodyOf(probeResponse);
        return PortAnswer.make({
          status: probeResponse.status,
          body: new TextDecoder().decode(failedBody ?? new Uint8Array()),
        });
      }, Effect.scoped);

      return { forwardHttp, forwardWebSocket, probe };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}

/**
 * A 502's body, read whole: a provider's own answer for a port nothing listens on can say so only
 * in it. Any other body stays a stream; null for those.
 */
const failedBodyOf = (clientResponse: HttpClientResponse.HttpClientResponse) => {
  if (clientResponse.status !== 502) return Effect.succeed(null);
  return clientResponse.arrayBuffer.pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
    Effect.mapError((clientError) => new PortUnreachable({ message: clientError.message })),
  );
};
