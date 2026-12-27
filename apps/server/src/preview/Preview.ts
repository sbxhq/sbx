import {
  ApplicationState,
  type ConnectionId,
  type SandboxId,
  SandboxState,
  SandboxStates,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { makeEdgeCached } from "../cache/EdgeCache.ts";
import { Connection } from "../connection/Connection.ts";
import { AfterResponse } from "../http/AfterResponse.ts";
import { isWebSocketUpgrade } from "../http/webSockets.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { Tunnel } from "../tunnel/Tunnel.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { previewLabelOf, previewTargetOf, recipePreviewsOf } from "./previewAddress.ts";
import {
  methodNotAllowedPage,
  noPreviewPage,
  notFoundPage,
  reservedPortPage,
  runningLimitPage,
  STATUS_PATH,
  PreviewPort,
  PreviewProgress,
  progressPage,
  progressStepOf,
  type SandboxDoing,
} from "./previewPages.ts";
import { PreviewVisitor } from "./PreviewAuthentication.ts";
import { ForwardedRequest, PreviewProxy } from "./PreviewProxy.ts";
import { PreviewRoute, PreviewRouteCache } from "./PreviewRouteCache.ts";
import { API_KEY_HEADER, previewCookieOf } from "./PreviewSignIn.ts";
import { makeSettledCache } from "../cache/settledCache.ts";

/** How long a port that answered stays up, in the data center; a closed answer asks again. */
const READY_SECONDS = 300;

/** How long a port's endpoint is used before the provider is asked again; a failure asks again. */
const ENDPOINT_TIME_TO_LIVE = Duration.minutes(5);

const CACHE_CAPACITY = 10_000;

/** A sandbox's use is written at most this often in a data center. */
const ACTIVITY_SECONDS = 60;

/** Headers of sbx's own on a preview host, never forwarded to the app. */
const OWN_HEADERS: ReadonlyArray<string> = [API_KEY_HEADER];

/** A port of one VM at one revision: a pause, a restart or a new VM gets an endpoint of its own. */
class EndpointKey extends Data.Class<{
  readonly sandboxId: SandboxId;
  readonly connectionId: ConnectionId;
  readonly externalId: string;
  readonly revision: number;
  readonly port: number;
}> {}

/** A port, and the path that answers once it is up: none takes any answer. */
class ReadinessKey extends Data.Class<{
  readonly endpointKey: EndpointKey;
  readonly health: string | null;
  readonly tunnel: PreviewRoute["tunnel"];
}> {}

/** Whose use a request records: through the tunnel, a provider that counts only its own traffic is told too. */
class ActivityKey extends Data.Class<{
  readonly sandboxId: SandboxId;
  readonly connectionId: ConnectionId;
  readonly externalId: string;
  readonly throughTunnel: boolean;
}> {}

/** The sandbox paused, moved to another VM or went since its route was read. */
class SandboxMovedOn extends Schema.TaggedError<SandboxMovedOn>()("SandboxMovedOn", {
  sandboxId: Schema.String,
}) {}

const endpointTimeToLive = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return ENDPOINT_TIME_TO_LIVE;
  return Duration.zero;
};

/** What the sandbox is doing in a state that isn't running yet; a paused one is woken. */
const DOING_IN_STATE: { readonly [State in SandboxState]?: SandboxDoing } = {
  [SandboxStates.Creating]: "creating",
  [SandboxStates.Restarting]: "restarting",
  [SandboxStates.Updating]: "updating",
  [SandboxStates.Paused]: "waking",
  [SandboxStates.Resuming]: "waking",
  [SandboxStates.Pausing]: "pausing",
};

/** The port the recipe opens as the preview `name`: a port no preview names isn't served. */
const previewPortOf = (previewRoute: PreviewRoute, name: string) =>
  Option.map(
    Option.fromUndefinedOr(
      recipePreviewsOf(previewRoute.sbxYaml).find((recipePreview) => recipePreview.name === name),
    ),
    (recipePreview) => PreviewPort.make(recipePreview),
  );

const endpointKeyOf = (
  previewRoute: PreviewRoute & { readonly externalId: string },
  previewPort: PreviewPort,
) =>
  new EndpointKey({
    sandboxId: previewRoute.sandboxId,
    connectionId: previewRoute.connectionId,
    externalId: previewRoute.externalId,
    revision: previewRoute.revision,
    port: previewPort.port,
  });

/** An app whose processes ended or never started: waiting won't bring it back, a restart will. */
const hasStopped = Schema.is(ApplicationState.pick(["failed", "stopped", "unprepared"]));

/** Where a preview of the sandbox is on its way, before its port answers. */
const progressOf = (previewRoute: PreviewRoute): PreviewProgress => {
  if (previewRoute.state === SandboxStates.Failed) return PreviewProgress.SandboxFailed();
  const doing = DOING_IN_STATE[previewRoute.state];
  if (doing !== undefined) return PreviewProgress.StartingSandbox({ doing });
  const { applicationState } = previewRoute;
  if (hasStopped(applicationState)) {
    return PreviewProgress.AppFailed({ applicationState });
  }
  if (applicationState === "starting") return PreviewProgress.StartingApp();
  return PreviewProgress.WaitingForPort();
};

/** Serves previews: wakes a paused sandbox, shows a page while it or its app isn't there. */
export class Preview extends Context.Service<Preview>()("@sbx/server/preview/Preview", {
  make: Effect.gen(function* () {
    const sandboxStore = yield* SandboxStore;
    const routes = yield* PreviewRouteCache;
    const connection = yield* Connection;
    const tunnel = yield* Tunnel;
    const previewProxy = yield* PreviewProxy;
    const { previewUrl, authUrl } = yield* ServerConfig;
    /** Cookies of sbx's own on a preview host, never forwarded to the app nor set by it. */
    const ownCookies: ReadonlyArray<string> = [previewCookieOf(previewUrl)];
    const sandboxesUrl = new URL("/sandboxes", authUrl).href;

    const extendLifetime = Effect.fnUntraced(
      function* (connectionId: ConnectionId, externalId: string) {
        const providerClient = yield* connection.clientFor(connectionId);
        if (providerClient.extendLifetime === undefined) return;
        yield* providerClient.extendLifetime(externalId);
      },
      Effect.catch((error) => Effect.logWarning("A sandbox's lifetime wasn't extended", { error })),
    );

    // Written before the request is forwarded, so the idle pause can't take a sandbox mid-request.
    const activity = makeEdgeCached({
      origin: previewUrl.origin,
      namespace: "preview-activity",
      keyOf: ({ sandboxId, externalId, throughTunnel }: ActivityKey) =>
        [sandboxId, externalId, throughTunnel].join("/"),
      schema: Schema.Boolean,
      lookup: Effect.fnUntraced(function* ({
        sandboxId,
        connectionId,
        externalId,
        throughTunnel,
      }: ActivityKey) {
        yield* sandboxStore.markActive(sandboxId);
        if (throughTunnel) {
          const afterResponse = yield* AfterResponse;
          yield* afterResponse.defer(extendLifetime(connectionId, externalId));
        }
        return true;
      }),
      secondsOf: () => ACTIVITY_SECONDS,
    });

    /**
     * The provider's private endpoint for the port, which resolving may run a command in the VM
     * for. Kept in the isolate only: it can carry the provider's credentials.
     */
    const endpoints = yield* makeSettledCache(
      Effect.fnUntraced(function* ({ sandboxId, connectionId, externalId, port }: EndpointKey) {
        // Resolving can wake a paused VM at some providers, so a cached route is never enough.
        const currentRoute = yield* routes.refresh(sandboxId);
        if (
          Option.isNone(currentRoute) ||
          currentRoute.value.state !== SandboxStates.Running ||
          currentRoute.value.externalId !== externalId
        ) {
          return yield* new SandboxMovedOn({ sandboxId });
        }
        const providerClient = yield* connection.clientFor(connectionId);
        const portEndpoint = yield* providerClient.portEndpoint({ externalId, port });
        return { portEndpoint, isPortClosed: providerClient.isPortClosed };
      }),
      { capacity: CACHE_CAPACITY, timeToLive: endpointTimeToLive },
    );

    const tunnelEndpointOf = (sandboxTunnel: PreviewRoute["tunnel"], port: number) => {
      if (sandboxTunnel === null) return Option.none();
      return tunnel.endpointOf(sandboxTunnel, port);
    };

    const endpointOf = (endpointKey: EndpointKey, sandboxTunnel: PreviewRoute["tunnel"]) => {
      const tunnelEndpoint = tunnelEndpointOf(sandboxTunnel, endpointKey.port);
      if (Option.isSome(tunnelEndpoint)) return Effect.succeed(tunnelEndpoint.value);
      return endpoints.get(endpointKey);
    };

    /**
     * Whether something listens on the port, at its health path with a success status when the
     * recipe gives one.
     */
    const readiness = makeEdgeCached({
      origin: previewUrl.origin,
      namespace: "preview-readiness",
      keyOf: ({ endpointKey, health }: ReadinessKey) =>
        [
          endpointKey.sandboxId,
          endpointKey.externalId,
          endpointKey.revision,
          endpointKey.port,
          health ?? "",
        ].join("/"),
      schema: Schema.Boolean,
      lookup: Effect.fnUntraced(
        function* ({ endpointKey, health, tunnel: sandboxTunnel }: ReadinessKey) {
          const { portEndpoint, isPortClosed } = yield* endpointOf(endpointKey, sandboxTunnel);
          const portAnswer = yield* previewProxy
            .probe(portEndpoint, health ?? "/")
            .pipe(Effect.tapError(() => endpoints.invalidate(endpointKey)));
          // How a provider reaches a port can depend on how the app listens (loopback only or every
          // address), so a port found closed gets its endpoint again once it opens.
          if (isPortClosed(portAnswer)) {
            yield* endpoints.invalidate(endpointKey);
            return false;
          }
          return health === null || portAnswer.status < 400;
        },
        (probing, { endpointKey }: ReadinessKey) =>
          probing.pipe(
            Effect.orElseSucceed(() => false),
            // A port that doesn't answer may be a sandbox that paused: the next read sees it.
            Effect.tap((ready) => {
              if (ready) return Effect.void;
              return routes.invalidate(endpointKey.sandboxId);
            }),
          ),
      ),
      secondsOf: (ready) => {
        if (ready) return READY_SECONDS;
        return 0;
      },
    });

    /** Whether the preview's port is up, for the waiting page's poll: never wakes the sandbox. */
    const isReady = Effect.fnUntraced(
      function* (previewRoute: PreviewRoute, previewPort: PreviewPort) {
        const { externalId } = previewRoute;
        if (previewRoute.state !== SandboxStates.Running || externalId === null) return false;
        if (Option.isNone(tunnelEndpointOf(previewRoute.tunnel, previewPort.port))) {
          const providerClient = yield* connection.clientFor(previewRoute.connectionId);
          if (providerClient.reservedPorts.includes(previewPort.port)) return false;
        }
        return yield* readiness.get(
          new ReadinessKey({
            endpointKey: endpointKeyOf({ ...previewRoute, externalId }, previewPort),
            health: previewPort.health,
            tunnel: previewRoute.tunnel,
          }),
        );
      },
      Effect.orElseSucceed(() => false),
    );

    const forward = Effect.fnUntraced(
      function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        previewRoute: PreviewRoute & { readonly externalId: string },
        previewPort: PreviewPort,
        previewOrigin: string,
      ) {
        const about = previewRoute.repositoryName;
        const { port, health } = previewPort;
        const { sandboxId, connectionId, externalId } = previewRoute;
        // The tunnel carries no reserved port, so only the provider's way asks for its client.
        const throughTunnel = Option.isSome(tunnelEndpointOf(previewRoute.tunnel, port));
        if (!throughTunnel) {
          const providerClient = yield* connection.clientFor(connectionId);
          if (providerClient.reservedPorts.includes(port)) return reservedPortPage(port, about);
        }
        const endpointKey = endpointKeyOf(previewRoute, previewPort);
        const readinessKey = new ReadinessKey({ endpointKey, health, tunnel: previewRoute.tunnel });
        // Until its health path answers, a port can answer with the app's own errors.
        if (health !== null && !(yield* readiness.get(readinessKey))) {
          return progressPage(progressOf(previewRoute), previewPort, { sandboxesUrl, about });
        }
        // A closed port or a lost endpoint reads the sandbox again: it may have paused or moved on.
        const forgetPort = Effect.all(
          [
            readiness.invalidate(readinessKey),
            endpoints.invalidate(endpointKey),
            routes.invalidate(sandboxId),
          ],
          { discard: true },
        );
        const { portEndpoint, isPortClosed } = yield* endpointOf(
          endpointKey,
          previewRoute.tunnel,
        ).pipe(Effect.tapError(() => forgetPort));
        const forwardedRequest = ForwardedRequest.make({
          portEndpoint,
          port,
          previewOrigin,
          ownCookies,
          ownHeaders: OWN_HEADERS,
        });
        const recordUse = activity.get(
          new ActivityKey({ sandboxId, connectionId, externalId, throughTunnel }),
        );
        if (isWebSocketUpgrade(httpServerRequest)) {
          // Opening it is use, as a request is; a tab left open with hot reload keeps nothing up.
          // Its response ends with the socket, so the provider is told now.
          yield* recordUse.pipe(
            Effect.provideService(AfterResponse, { defer: (effect) => effect }),
          );
          yield* previewProxy
            .forwardWebSocket(httpServerRequest, forwardedRequest)
            .pipe(Effect.tapError(() => forgetPort));
          return HttpServerResponse.empty();
        }
        yield* recordUse;
        const { portAnswer, forwardedResponse } = yield* previewProxy
          .forwardHttp(httpServerRequest, forwardedRequest)
          .pipe(Effect.tapErrorTag("PortUnreachable", () => forgetPort));
        if (!isPortClosed(portAnswer)) return forwardedResponse;
        yield* forgetPort;
        return progressPage(progressOf(previewRoute), previewPort, { sandboxesUrl, about });
      },
      (forwarding, _httpServerRequest, previewRoute, previewPort) =>
        forwarding.pipe(
          Effect.catchTag("MethodNotForwarded", ({ method }) =>
            Effect.succeed(methodNotAllowedPage(method)),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("A preview request didn't reach its sandbox", cause).pipe(
              Effect.as(
                progressPage(PreviewProgress.Unreachable(), previewPort, {
                  sandboxesUrl,
                  about: previewRoute.repositoryName,
                }),
              ),
            ),
          ),
        ),
    );

    /** Answers a request to a preview host: the sandbox and the port its first label names. */
    const serve = Effect.fn("Preview.serve")(function* (
      httpServerRequest: HttpServerRequest.HttpServerRequest,
    ) {
      const label = previewLabelOf(previewUrl, httpServerRequest.headers.host ?? "");
      if (Option.isNone(label)) return notFoundPage();
      const previewTarget = previewTargetOf(label.value);
      if (Option.isNone(previewTarget)) return notFoundPage();
      const { sandboxId } = previewTarget.value;
      const previewRoute = yield* routes.get(sandboxId);
      if (Option.isNone(previewRoute)) return notFoundPage();
      const route = previewRoute.value;
      const about = route.repositoryName;
      const previewOrigin = `${previewUrl.protocol}//${label.value}.${previewUrl.host}`;
      const { pathname } = new URL(httpServerRequest.url, previewOrigin);
      if (route.state === SandboxStates.Deleting) return notFoundPage();
      const previewPort = previewPortOf(route, previewTarget.value.name);
      if (Option.isNone(previewPort)) {
        // The recipe may have named it since the route was kept.
        yield* routes.invalidate(sandboxId);
        return noPreviewPage(previewTarget.value.name, about);
      }
      if (pathname === STATUS_PATH) {
        const ready = yield* isReady(route, previewPort.value);
        return HttpServerResponse.jsonUnsafe(
          { state: route.state, step: progressStepOf(progressOf(route)), ready },
          { headers: { "cache-control": "no-store" } },
        );
      }
      const { externalId } = route;
      if (route.state !== SandboxStates.Running || externalId === null) {
        const { actor } = yield* PreviewVisitor;
        const sandboxReadiness = yield* Effect.result(
          sandboxStore.ensure({ ...route, goal: "running", actor }),
        );
        if (Result.isFailure(sandboxReadiness))
          return runningLimitPage(sandboxReadiness.failure.message, about);
        return progressPage(progressOf(route), previewPort.value, { sandboxesUrl, about });
      }
      return yield* forward(
        httpServerRequest,
        { ...route, externalId },
        previewPort.value,
        previewOrigin,
      );
    });

    return { serve };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(PreviewProxy.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(PreviewRouteCache.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Tunnel.layer),
    Layer.provide(ServerConfig.layer),
  );
}
