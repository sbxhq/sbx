import {
  ApplicationState,
  ConnectionId,
  OrganizationId,
  PREVIEW_RELAY_ANSWER,
  PREVIEW_RELAY_PORT,
  PREVIEW_RELAY_PORT_HEADER,
  SandboxId,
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
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { Connection } from "../connection/Connection.ts";
import type { PortAnswer, PortEndpoint } from "../connection/provider/ProviderClient.ts";
import { isWebSocketUpgrade } from "../http/webSockets.ts";
import { Repository } from "../repository/Repository.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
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
import { API_KEY_HEADER, PREVIEW_COOKIE } from "./PreviewSignIn.ts";
import { makeSettledCache } from "../cache/settledCache.ts";

/** How long a preview request trusts what it read of a sandbox: a burst reads it again only until one read finishes. */
const ROUTE_TIME_TO_LIVE = Duration.seconds(2);

/** How long a port that answered stays up for the waiting page; a closed answer asks again. */
const READY_TIME_TO_LIVE = Duration.minutes(5);

/** How long a port's endpoint is used before the provider is asked again; a failure asks again. */
const ENDPOINT_TIME_TO_LIVE = Duration.minutes(5);

/** How long a VM found without the preview relay is trusted to have none. */
const NO_RELAY_TIME_TO_LIVE = Duration.minutes(1);

const CACHE_CAPACITY = 10_000;

/** A sandbox's use is written at most this often, and again this often while a WebSocket is open. */
const ACTIVITY_INTERVAL = Duration.minutes(1);

/** Cookies and headers of sbx's own on a preview host, never forwarded to the app. */
const OWN_COOKIES: ReadonlyArray<string> = [PREVIEW_COOKIE];
const OWN_HEADERS: ReadonlyArray<string> = [API_KEY_HEADER, PREVIEW_RELAY_PORT_HEADER];

/** One VM at one revision: a pause, a restart or a new VM may start with the preview relay or not. */
class RelayKey extends Data.Class<{
  readonly connectionId: ConnectionId;
  readonly externalId: string;
  readonly revision: number;
}> {}

/** A port of one VM at one revision: a pause, a restart or a new VM gets an endpoint of its own. */
class EndpointKey extends Data.Class<{
  readonly connectionId: ConnectionId;
  readonly externalId: string;
  readonly revision: number;
  readonly port: number;
}> {}

const relayKeyOf = ({ connectionId, externalId, revision }: EndpointKey) =>
  new RelayKey({ connectionId, externalId, revision });

const isRelayAnswer = ({ status, body }: PortAnswer) =>
  status === 502 && body.startsWith(PREVIEW_RELAY_ANSWER);

/**
 * Through the VM's preview relay, or straight to the port on a VM without one. `isEndpointLost` is
 * the provider's own closed answer, for the app's port or the relay's: the endpoint is asked again.
 */
interface PortRoute {
  readonly portEndpoint: PortEndpoint;
  readonly appOrigin: Redacted.Redacted;
  readonly relayed: boolean;
  readonly isEndpointLost: (portAnswer: PortAnswer) => boolean;
}

const isPortClosed = (portRoute: PortRoute, portAnswer: PortAnswer) =>
  portRoute.isEndpointLost(portAnswer) || (portRoute.relayed && isRelayAnswer(portAnswer));

/** A port, and the path that answers once it is up: none takes any answer. */
class ReadinessKey extends Data.Class<{
  readonly endpointKey: EndpointKey;
  readonly health: string | null;
}> {}

const endpointTimeToLive = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return ENDPOINT_TIME_TO_LIVE;
  return Duration.zero;
};

const relayTimeToLive = <E>(exit: Exit.Exit<Option.Option<PortEndpoint>, E>) => {
  if (Exit.isFailure(exit)) return Duration.zero;
  if (Option.isSome(exit.value)) return ENDPOINT_TIME_TO_LIVE;
  return NO_RELAY_TIME_TO_LIVE;
};

/** A port that was up stays so until a request finds it closed; one that wasn't is asked again. */
const readinessTimeToLive = (exit: Exit.Exit<boolean>) => {
  if (Exit.isSuccess(exit) && exit.value) return READY_TIME_TO_LIVE;
  return Duration.zero;
};

/** What a preview request needs of its sandbox. */
const PreviewRoute = Schema.Struct({
  sandboxId: SandboxId,
  organizationId: OrganizationId,
  connectionId: ConnectionId,
  state: SandboxState,
  applicationState: Schema.NullOr(ApplicationState),
  externalId: Schema.NullOr(Schema.String),
  revision: Schema.Int,
  sbxYaml: Schema.String,
  /** The repository, shown on sbx's own pages. */
  repositoryName: Schema.String,
});
type PreviewRoute = typeof PreviewRoute.Type;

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
    connectionId: previewRoute.connectionId,
    externalId: previewRoute.externalId,
    revision: previewRoute.revision,
    port: previewPort.port,
  });

/** An app whose processes ended: waiting won't bring it back, a restart will. */
const hasStopped = Schema.is(ApplicationState.pick(["failed", "stopped"]));

/** Where a preview of the sandbox is on its way, before its port answers. */
const progressOf = (previewRoute: PreviewRoute): PreviewProgress => {
  if (previewRoute.state === SandboxStates.Failed) return PreviewProgress.SandboxFailed();
  const doing = DOING_IN_STATE[previewRoute.state];
  if (doing !== undefined) return PreviewProgress.StartingSandbox({ doing });
  const { applicationState } = previewRoute;
  if (hasStopped(applicationState)) {
    return PreviewProgress.AppFailed({ stopped: applicationState === "stopped" });
  }
  if (applicationState === "starting") return PreviewProgress.StartingApp();
  return PreviewProgress.WaitingForPort();
};

/** Serves previews: wakes a paused sandbox, shows a page while it or its app isn't there. */
export class Preview extends Context.Service<Preview>()("@sbx/server/preview/Preview", {
  make: Effect.gen(function* () {
    const sandboxStore = yield* SandboxStore;
    const repository = yield* Repository;
    const connection = yield* Connection;
    const previewProxy = yield* PreviewProxy;
    const { previewUrl, authUrl } = yield* ServerConfig;
    const sandboxesUrl = new URL("/sandboxes", authUrl).href;

    // An entry lives a minute, so a sandbox's use is written once a minute however busy it is.
    const activity = yield* makeSettledCache(sandboxStore.markActive, {
      capacity: CACHE_CAPACITY,
      timeToLive: () => ACTIVITY_INTERVAL,
    });
    const markActive = (sandboxId: SandboxId) => activity.get(sandboxId);

    /** The sandbox and its repository, each read through its own feature's service. */
    const readRoute = Effect.fnUntraced(function* (sandboxId: SandboxId) {
      const storedSandbox = yield* sandboxStore.findOne(sandboxId).pipe(Effect.option);
      if (Option.isNone(storedSandbox)) return Option.none<PreviewRoute>();
      const { organizationId, repositoryId } = storedSandbox.value;
      const [sandboxRepository, repositoryRecipe] = yield* Effect.all(
        [
          repository.get(organizationId, repositoryId),
          repository.recipe(organizationId, repositoryId),
        ],
        { concurrency: 2 },
      ).pipe(Effect.orDie);
      return Option.some(
        PreviewRoute.make({
          sandboxId,
          organizationId,
          connectionId: storedSandbox.value.connectionId,
          state: storedSandbox.value.state,
          applicationState: storedSandbox.value.applicationState,
          externalId: storedSandbox.value.externalId,
          revision: storedSandbox.value.revision,
          sbxYaml: repositoryRecipe.sbxYaml,
          repositoryName: `${sandboxRepository.owner}/${sandboxRepository.name}`,
        }),
      );
    });

    const routes = yield* makeSettledCache(readRoute, {
      capacity: CACHE_CAPACITY,
      timeToLive: () => ROUTE_TIME_TO_LIVE,
    });

    /** The endpoint of the VM's preview relay; none on a base image from before the relay. */
    const relays = yield* makeSettledCache(
      Effect.fnUntraced(function* ({ connectionId, externalId }: RelayKey) {
        const providerClient = yield* connection.clientFor(connectionId);
        const relayEndpoint = yield* providerClient.portEndpoint({
          externalId,
          port: PREVIEW_RELAY_PORT,
        });
        const relayAnswer = yield* previewProxy.probe(relayEndpoint, "/");
        if (!isRelayAnswer(relayAnswer)) return Option.none<PortEndpoint>();
        return Option.some(relayEndpoint);
      }),
      { capacity: CACHE_CAPACITY, timeToLive: relayTimeToLive },
    );

    /** The relay's endpoint naming the port, else the port's own, which may run a command in the VM. */
    const endpoints = yield* makeSettledCache(
      Effect.fnUntraced(function* (endpointKey: EndpointKey) {
        const { connectionId, externalId, port } = endpointKey;
        const providerClient = yield* connection.clientFor(connectionId);
        const relay = yield* relays
          .get(relayKeyOf(endpointKey))
          .pipe(Effect.orElseSucceed(() => Option.none<PortEndpoint>()));
        if (Option.isSome(relay)) {
          const { headers } = relay.value;
          return {
            portEndpoint: {
              ...relay.value,
              headers: { ...headers, [PREVIEW_RELAY_PORT_HEADER]: Redacted.make(String(port)) },
            },
            appOrigin: Redacted.make(`http://localhost:${port}`),
            relayed: true,
            isEndpointLost: providerClient.isPortClosed,
          };
        }
        const portEndpoint = yield* providerClient.portEndpoint({ externalId, port });
        return {
          portEndpoint,
          appOrigin: portEndpoint.origin,
          relayed: false,
          isEndpointLost: providerClient.isPortClosed,
        };
      }),
      { capacity: CACHE_CAPACITY, timeToLive: endpointTimeToLive },
    );

    const forgetEndpoint = Effect.fnUntraced(function* (
      endpointKey: EndpointKey,
      portRoute: PortRoute,
    ) {
      yield* endpoints.invalidate(endpointKey);
      if (portRoute.relayed) yield* relays.invalidate(relayKeyOf(endpointKey));
    });

    /**
     * Whether something listens on the port, at its health path with a success status when the
     * recipe gives one.
     */
    const readiness = yield* makeSettledCache<ReadinessKey, boolean, never, never>(
      Effect.fnUntraced(
        function* ({ endpointKey, health }: ReadinessKey) {
          const portRoute = yield* endpoints.get(endpointKey);
          const portAnswer = yield* previewProxy
            .probe(portRoute.portEndpoint, health ?? "/")
            .pipe(Effect.tapError(() => forgetEndpoint(endpointKey, portRoute)));
          // How a provider reaches a port can depend on how the app listens, and a relay can be
          // gone; a port the relay found closed keeps its endpoint.
          if (portRoute.isEndpointLost(portAnswer)) yield* forgetEndpoint(endpointKey, portRoute);
          if (isPortClosed(portRoute, portAnswer)) return false;
          return health === null || portAnswer.status < 400;
        },
        Effect.orElseSucceed(() => false),
      ),
      { capacity: CACHE_CAPACITY, timeToLive: readinessTimeToLive },
    );

    /** Whether the preview's port is up, for the waiting page's poll: never wakes the sandbox. */
    const isReady = Effect.fnUntraced(
      function* (previewRoute: PreviewRoute, previewPort: PreviewPort) {
        const { externalId } = previewRoute;
        if (previewRoute.state !== SandboxStates.Running || externalId === null) return false;
        const providerClient = yield* connection.clientFor(previewRoute.connectionId);
        if (providerClient.reservedPorts.includes(previewPort.port)) return false;
        return yield* readiness.get(
          new ReadinessKey({
            endpointKey: endpointKeyOf({ ...previewRoute, externalId }, previewPort),
            health: previewPort.health,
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
        const providerClient = yield* connection.clientFor(previewRoute.connectionId);
        if (providerClient.reservedPorts.includes(port)) return reservedPortPage(port, about);
        const endpointKey = endpointKeyOf(previewRoute, previewPort);
        const readinessKey = new ReadinessKey({ endpointKey, health });
        // Until its health path answers, a port can answer with the app's own errors.
        if (health !== null && !(yield* readiness.get(readinessKey))) {
          return progressPage(progressOf(previewRoute), previewPort, { sandboxesUrl, about });
        }
        const portRoute = yield* endpoints.get(endpointKey);
        // A closed port or a lost endpoint asks the provider again: the VM may have moved on.
        const forgetPort = Effect.andThen(
          readiness.invalidate(readinessKey),
          forgetEndpoint(endpointKey, portRoute),
        );
        const forwardedRequest = ForwardedRequest.make({
          portEndpoint: portRoute.portEndpoint,
          appOrigin: portRoute.appOrigin,
          previewOrigin,
          ownCookies: OWN_COOKIES,
          ownHeaders: OWN_HEADERS,
        });
        yield* markActive(previewRoute.sandboxId);
        if (isWebSocketUpgrade(httpServerRequest)) {
          // Opening it is use, as a request is; a tab left open with hot reload keeps nothing up.
          yield* previewProxy
            .forwardWebSocket(httpServerRequest, forwardedRequest)
            .pipe(Effect.tapError(() => forgetPort));
          return HttpServerResponse.empty();
        }
        const { portAnswer, forwardedResponse } = yield* previewProxy
          .forwardHttp(httpServerRequest, forwardedRequest)
          .pipe(Effect.tapErrorTag("PortUnreachable", () => forgetPort));
        if (!isPortClosed(portRoute, portAnswer)) return forwardedResponse;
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
      if (Option.isNone(previewPort)) return noPreviewPage(previewTarget.value.name, about);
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
        if (route.state === SandboxStates.Paused) yield* routes.invalidate(sandboxId);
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
    Layer.provide(Repository.layer),
    Layer.provide(Connection.layer),
    Layer.provide(ServerConfig.layer),
  );
}
