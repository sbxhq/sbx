import { once } from "node:events";
import { createServer } from "node:http";

import * as Effect from "effect/Effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Socket from "effect/socket/Socket";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { ForwardedRequest, PreviewProxy } from "../apps/server/src/preview/PreviewProxy.ts";

// HTTP only: forwarding a WebSocket needs a server's upgrade, which this doesn't run.

const previewOrigin = "https://web.preview.example.net";

/** Stands in for a provider's port endpoint: refuses a request without the endpoint's credentials. */
const portEndpointServer = createServer((request, response) => {
  const { headers, url } = request;
  if (headers["x-port-key"] !== "endpoint-key" || !headers.cookie?.includes("port=granted")) {
    response.writeHead(403).end();
    return;
  }
  if (url === "/login") {
    response
      .writeHead(302, {
        location: `http://${headers.host}/home`,
        "set-cookie": [
          "port=replaced",
          "sbx_preview=replaced",
          "session=one",
          "app=two",
          "shared=three; Path=/; domain=preview.example.net; HttpOnly",
        ],
        "x-port-key": "endpoint-key",
      })
      .end();
    return;
  }
  if (url === "/localhost-redirect") {
    response.writeHead(302, { location: "http://localhost:5173/next" }).end();
    return;
  }
  if (url === "/closed") {
    response.writeHead(502).end("upstream unavailable");
    return;
  }
  if (url === "/echo") {
    request.pipe(response);
    return;
  }
  response.end(JSON.stringify({ url, headers }));
});

let forwardedRequest: ForwardedRequest;

beforeAll(async () => {
  portEndpointServer.listen(0, "127.0.0.1");
  await once(portEndpointServer, "listening");
  const address = portEndpointServer.address();
  if (address === null || typeof address === "string") throw new Error("No port to listen on.");
  const endpointOrigin = Redacted.make(`http://127.0.0.1:${address.port}`);
  forwardedRequest = ForwardedRequest.make({
    previewOrigin,
    ownHeaders: ["x-api-key"],
    ownCookies: ["sbx_preview"],
    portEndpoint: {
      origin: endpointOrigin,
      headers: { "x-port-key": Redacted.make("endpoint-key") },
      cookies: { port: Redacted.make("granted") },
    },
    appOrigin: endpointOrigin,
  });
});

afterAll(() => {
  portEndpointServer.closeAllConnections();
  portEndpointServer.close();
});

const runWithProxy = <A, E>(use: (previewProxy: PreviewProxy["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    PreviewProxy.use(use).pipe(
      Effect.provide(
        PreviewProxy.layer.pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      ),
    ),
  );

const forward = (
  path: string,
  requestInit?: RequestInit,
  sentForwardedRequest: ForwardedRequest = forwardedRequest,
) =>
  runWithProxy((previewProxy) =>
    previewProxy
      .forwardHttp(
        HttpServerRequest.fromWeb(new Request(previewOrigin + path, requestInit)),
        sentForwardedRequest,
      )
      .pipe(
        Effect.map(({ portAnswer, forwardedResponse }) => ({
          portAnswer,
          response: HttpServerResponse.toWeb(forwardedResponse),
        })),
      ),
  );

it("sends a path starting with // to the endpoint, with its credentials and none of sbx's", async () => {
  const { response } = await forward("//other.example.net/path?q=yes", {
    headers: {
      cookie: "app=one; sbx_preview=private; port=spoof",
      "x-api-key": "private",
      "x-port-key": "spoof",
      authorization: "Bearer app",
      origin: previewOrigin,
      referer: `${previewOrigin}.other.example.net/form`,
    },
  });
  const reply = await response.json();
  expect(reply).toMatchObject({
    url: "//other.example.net/path?q=yes",
    headers: {
      cookie: "app=one; port=granted",
      authorization: "Bearer app",
      origin: Redacted.value(forwardedRequest.portEndpoint.origin),
      referer: `${previewOrigin}.other.example.net/form`,
      "x-forwarded-host": "web.preview.example.net",
    },
  });
  expect(JSON.stringify(reply)).not.toContain("private");
});

it("answers the app's redirects and host-only cookies without the endpoint's credentials", async () => {
  const { response } = await forward("/login");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(`${previewOrigin}/home`);
  expect(response.headers.getSetCookie()).toEqual([
    "session=one",
    "app=two",
    "shared=three; Path=/; HttpOnly",
  ]);
  expect(response.headers.has("x-port-key")).toBe(false);
});

it("streams a binary request body and answer", async () => {
  const bytes = new Uint8Array(65_536).fill(255);
  const { response } = await forward("/echo", { method: "POST", body: bytes });
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});

it("reads a 502's body for the provider's closed-port answer, and still forwards it", async () => {
  const { portAnswer, response } = await forward("/closed");
  expect(portAnswer).toEqual({ status: 502, body: "upstream unavailable" });
  expect(await response.text()).toBe("upstream unavailable");
  const probed = await runWithProxy((previewProxy) =>
    previewProxy.probe(forwardedRequest.portEndpoint, "/closed"),
  );
  expect(probed).toEqual({ status: 502, body: "upstream unavailable" });
});

it("through the preview relay, gives the app its own localhost origin and redirects back from it", async () => {
  const relayed = ForwardedRequest.make({
    ...forwardedRequest,
    appOrigin: Redacted.make("http://localhost:5173"),
  });
  const { response } = await forward(
    "/form",
    { method: "POST", headers: { origin: previewOrigin, referer: `${previewOrigin}/form` } },
    relayed,
  );
  expect(await response.json()).toMatchObject({
    headers: { origin: "http://localhost:5173", referer: "http://localhost:5173/form" },
  });
  const redirected = await forward("/localhost-redirect", undefined, relayed);
  expect(redirected.response.headers.get("location")).toBe(`${previewOrigin}/next`);
});
