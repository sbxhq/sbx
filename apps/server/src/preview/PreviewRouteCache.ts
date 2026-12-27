import {
  ApplicationState,
  ConnectionId,
  OrganizationId,
  PreviewAccess,
  SandboxId,
  SandboxState,
  SandboxStates,
  STARTER_RECIPE,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { makeEdgeCached } from "../cache/EdgeCache.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { SandboxTunnel } from "../tunnel/Tunnel.ts";

/** What a preview request needs of its sandbox, its access check included. */
export const PreviewRoute = Schema.Struct({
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
  previewAccess: PreviewAccess,
  tunnel: Schema.NullOr(SandboxTunnel),
});
export type PreviewRoute = typeof PreviewRoute.Type;

/**
 * How long a serving sandbox's route is kept in the data center. A request that can't reach its
 * port drops it, and a call that could wake the VM reads the sandbox again first; a change of
 * preview access, or of the previews the recipe names, waits this long.
 */
const SERVING_ROUTE_SECONDS = 30;

/** An app that answers or may: the states a preview is forwarded in rather than waited for. */
const isServing = Schema.is(ApplicationState.pick(["healthy", "unverified"]));

/**
 * A preview's sandbox as one read in the data center's cache, shared by the access check and the
 * preview. Only a serving sandbox's is kept: the waiting page polls the others for their state.
 */
export class PreviewRouteCache extends Context.Service<PreviewRouteCache>()(
  "@sbx/server/preview/PreviewRouteCache",
  {
    make: Effect.gen(function* () {
      const sandboxStore = yield* SandboxStore;
      const { previewUrl } = yield* ServerConfig;

      const routes = makeEdgeCached({
        origin: previewUrl.origin,
        namespace: "preview-route",
        keyOf: (sandboxId: SandboxId) => sandboxId,
        schema: Schema.OptionFromNullOr(PreviewRoute),
        lookup: (sandboxId: SandboxId) =>
          sandboxStore.previewRouteOf(sandboxId).pipe(
            Effect.map(
              Option.map(({ sbxYaml, ...storedRoute }): PreviewRoute => ({
                ...storedRoute,
                sbxYaml: sbxYaml ?? STARTER_RECIPE.sbxYaml,
              })),
            ),
          ),
        secondsOf: Option.match({
          onNone: () => 0,
          onSome: ({ state, externalId, applicationState }) => {
            if (state !== SandboxStates.Running || externalId === null) return 0;
            if (!isServing(applicationState)) return 0;
            return SERVING_ROUTE_SECONDS;
          },
        }),
      });

      return { get: routes.get, refresh: routes.refresh, invalidate: routes.invalidate };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
