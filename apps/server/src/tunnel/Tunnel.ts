import { type OrganizationId, type SandboxId, SandboxStates, type TunnelId } from "@sbx/contract";
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isPortClosedBy, type PortEndpoint } from "../connection/provider/ProviderClient.ts";
import { Database } from "../database/Database.ts";
import { makeCircuitBreaker } from "../external/calls.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { sandboxes } from "../sandbox/schema.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { TunnelCloseJob, tunnelQueueOf } from "./messages.ts";
import { tunnels } from "./schema.ts";
import { TunnelClient } from "./TunnelClient.ts";

const TunnelConfig = Config.all({
  apiToken: Config.Redacted("SBX_TUNNEL_API_TOKEN"),
  accountId: Config.NonEmptyString("SBX_TUNNEL_ACCOUNT_ID"),
  zoneId: Config.NonEmptyString("SBX_TUNNEL_ZONE_ID"),
}).pipe(Config.option);

/** Each of the three on its own, to tell a stage without tunnels from one missing a variable. */
const TunnelVariables = Config.all([
  Config.option(Config.String("SBX_TUNNEL_API_TOKEN")),
  Config.option(Config.String("SBX_TUNNEL_ACCOUNT_ID")),
  Config.option(Config.String("SBX_TUNNEL_ZONE_ID")),
]);

/** How many hostnames, one per port, tunnels may hold at once: the zone's DNS records, less its own. */
const HostnameLimit = Config.Int("SBX_TUNNEL_HOSTNAME_LIMIT").pipe(Config.withDefault(150));

/** A paused sandbox's tunnel nobody used for this long is closed; its next start opens one again. */
const IDLE_AFTER = Duration.hours(12);

/**
 * Cloudflare's own answers: its 502 page when cloudflared can't reach the port, and 530 when no
 * connector runs. An app's own 502 doesn't carry Cloudflare's page, so it reaches the browser.
 */
const isPortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["cloudflare"] },
  { status: 530, bodyIncludes: [] },
]);

/** 128 random bits, so a hostname can't be guessed from anything a person sees. */
const randomLabel = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** A paused sandbox nobody used since `idleSince`, or whose tunnel is that old when nobody ever did. */
const isIdleSince = (idleSince: Date) =>
  and(
    eq(sandboxes.state, SandboxStates.Paused),
    or(
      lt(sandboxes.lastActiveAt, idleSince),
      and(isNull(sandboxes.lastActiveAt), lt(tunnels.createdAt, idleSince)),
    ),
  );

export const SandboxTunnel = Schema.Struct({
  cloudflareTunnelId: Schema.NullOr(Schema.String),
  connected: Schema.Boolean,
  label: Schema.String,
  ports: Schema.Array(Schema.Int),
});
export type SandboxTunnel = typeof SandboxTunnel.Type;

/**
 * Each sandbox's tunnel, which previews reach the app's ports through once its connector is up.
 * Only the Worker reaches its hostnames: from the preview zone itself its own route doesn't take
 * them, from anywhere else it does. Without its configuration there are no tunnels, and previews go
 * through the provider.
 */
export class Tunnel extends Context.Service<Tunnel>()("@sbx/server/tunnel/Tunnel", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const sqlClient = yield* SqlClient.SqlClient;
    const outbox = yield* Outbox;
    const { previewUrl } = yield* ServerConfig;
    const hostnameLimit = yield* HostnameLimit;
    const httpClient = yield* HttpClient.HttpClient;
    const circuitBreaker = yield* makeCircuitBreaker("Tunnel");
    const tunnelConfig = yield* TunnelConfig;
    if (Option.isNone(tunnelConfig) && (yield* TunnelVariables).some(Option.isSome)) {
      yield* Effect.logWarning(
        "Tunnels are off: set all of SBX_TUNNEL_API_TOKEN, SBX_TUNNEL_ACCOUNT_ID and SBX_TUNNEL_ZONE_ID, or none",
      );
    }
    const tunnelClient = Option.map(tunnelConfig, (configured) =>
      TunnelClient({ ...configured, previewDomain: previewUrl.host, httpClient, circuitBreaker }),
    );

    const readTunnel = (sandboxId: SandboxId) =>
      database
        .select()
        .from(tunnels)
        .where(eq(tunnels.sandboxId, sandboxId))
        .pipe(
          Effect.map(([storedTunnel]) => Option.fromNullishOr(storedTunnel)),
          Effect.orDie,
        );

    /**
     * The tunnel's hostname for the port, once its connector is up; read from what the preview
     * already read of the sandbox, so a preview request asks no one for it.
     */
    const endpointOf = (sandboxTunnel: SandboxTunnel, port: number) => {
      if (Option.isNone(tunnelClient)) return Option.none();
      const { cloudflareTunnelId, connected, label, ports } = sandboxTunnel;
      if (!connected || cloudflareTunnelId === null || !ports.includes(port)) return Option.none();
      const portEndpoint: PortEndpoint = {
        origin: Redacted.make(`https://${tunnelClient.value.hostnameOf(label, port)}`),
        headers: {},
        cookies: {},
      };
      return Option.some({ portEndpoint, isPortClosed });
    };

    /**
     * Holds the sandbox's hostnames before any is made, as not connected, when the zone has room
     * for them; opens are counted one at a time, so two can't both take the last room.
     */
    const reserve = Effect.fnUntraced(
      function* (sandbox: {
        readonly sandboxId: SandboxId;
        readonly organizationId: OrganizationId;
        readonly ports: ReadonlyArray<number>;
      }) {
        // oxlint-disable-next-line sbx/no-raw-sql -- the zone's room is counted across every sandbox's tunnel, and no row stands for the zone to lock
        yield* sqlClient`select pg_advisory_xact_lock(hashtext('tunnel-hostnames'))`;
        const heldPorts = yield* database
          .select({ sandboxId: tunnels.sandboxId, ports: tunnels.ports })
          .from(tunnels);
        const heldByOthers = heldPorts
          .filter(({ sandboxId }) => sandboxId !== sandbox.sandboxId)
          .reduce((hostnames, { ports }) => hostnames + ports.length, 0);
        if (heldByOthers + sandbox.ports.length > hostnameLimit) return false;
        yield* database
          .insert(tunnels)
          .values({
            organizationId: sandbox.organizationId,
            sandboxId: sandbox.sandboxId,
            label: randomLabel(),
            ports: [...sandbox.ports],
            connected: false,
          })
          .onConflictDoUpdate({
            target: tunnels.sandboxId,
            set: { ports: [...sandbox.ports], connected: false },
          });
        return true;
      },
      sqlClient.withTransaction,
      Effect.orDie,
    );

    const recordCloudflareTunnelId = (tunnelId: TunnelId, cloudflareTunnelId: string | null) =>
      database
        .update(tunnels)
        .set({ cloudflareTunnelId })
        .where(eq(tunnels.id, tunnelId))
        .pipe(Effect.orDie);

    /**
     * Closes the sandbox's tunnel: a route read after the first statement sends no preview to it,
     * and one kept in a data center is dropped by the first request that finds the connector gone.
     * A close that fails halfway leaves previews on the provider, and the row for the next try.
     */
    const close = Effect.fn("Tunnel.close")(function* (sandboxId: SandboxId) {
      if (Option.isNone(tunnelClient)) return;
      const storedTunnel = yield* readTunnel(sandboxId);
      if (Option.isNone(storedTunnel)) return;
      const { id, label, cloudflareTunnelId } = storedTunnel.value;
      yield* database
        .update(tunnels)
        .set({ connected: false })
        .where(eq(tunnels.id, id))
        .pipe(Effect.orDie);
      yield* tunnelClient.value.remove(label, cloudflareTunnelId);
      yield* database.delete(tunnels).where(eq(tunnels.id, id)).pipe(Effect.orDie);
    });

    /**
     * Opens the sandbox's tunnel for its preview ports, or brings it in line with them, and answers
     * the connector's token for the step that starts it in the VM; previews use it once that step
     * says it connected. None without tunnels, without preview ports, or when the zone has no room
     * for its hostnames: the sandbox's previews then go through the provider.
     */
    const open = Effect.fn("Tunnel.open")(function* (sandbox: {
      readonly sandboxId: SandboxId;
      readonly organizationId: OrganizationId;
      readonly ports: ReadonlyArray<number>;
    }) {
      if (Option.isNone(tunnelClient)) return Option.none<Redacted.Redacted>();
      const client = tunnelClient.value;
      const ports = [...new Set(sandbox.ports)].toSorted((left, right) => left - right);
      if (ports.length === 0) {
        yield* close(sandbox.sandboxId);
        return Option.none<Redacted.Redacted>();
      }
      if (!(yield* reserve({ ...sandbox, ports }))) {
        yield* Effect.logWarning(
          "No room for a sandbox's tunnel: give the preview zone more DNS records and raise SBX_TUNNEL_HOSTNAME_LIMIT",
          { sandboxId: sandbox.sandboxId, hostnameLimit },
        );
        yield* close(sandbox.sandboxId);
        return Option.none<Redacted.Redacted>();
      }
      const storedTunnel = yield* readTunnel(sandbox.sandboxId).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.orDie,
      );
      let { cloudflareTunnelId } = storedTunnel;
      if (cloudflareTunnelId === null) {
        cloudflareTunnelId = yield* client.ensureTunnel(storedTunnel.label);
        yield* recordCloudflareTunnelId(storedTunnel.id, cloudflareTunnelId);
      }
      const routed = yield* client.route(cloudflareTunnelId, storedTunnel.label, ports).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.failure === "not-found",
          () => Effect.succeed(false),
        ),
      );
      // A tunnel deleted at Cloudflare is made again under the same label.
      if (!routed) {
        yield* recordCloudflareTunnelId(storedTunnel.id, null);
        cloudflareTunnelId = yield* client.ensureTunnel(storedTunnel.label);
        yield* recordCloudflareTunnelId(storedTunnel.id, cloudflareTunnelId);
        yield* client.route(cloudflareTunnelId, storedTunnel.label, ports);
      }
      return Option.some(yield* client.connectorToken(cloudflareTunnelId));
    });

    /** Its connector registered with Cloudflare: previews use the tunnel from their next route read. */
    const markConnected = Effect.fn("Tunnel.markConnected")(function* (sandboxId: SandboxId) {
      yield* database
        .update(tunnels)
        .set({ connected: true })
        .where(eq(tunnels.sandboxId, sandboxId))
        .pipe(Effect.orDie);
    });

    const idleSinceNow = DateTime.now.pipe(
      Effect.map((now) => DateTime.toDate(DateTime.subtractDuration(now, IDLE_AFTER))),
    );

    /** The `TunnelClose` job: only while the sandbox is still idle and the tunnel still the same. */
    const closeIfIdle = Effect.fn("Tunnel.closeIfIdle")(function* (
      sandboxId: SandboxId,
      tunnelId: TunnelId,
    ) {
      const idleSince = yield* idleSinceNow;
      const [stillIdle] = yield* database
        .select({ id: tunnels.id })
        .from(tunnels)
        .innerJoin(sandboxes, eq(sandboxes.id, tunnels.sandboxId))
        .where(and(eq(tunnels.id, tunnelId), isIdleSince(idleSince)))
        .pipe(Effect.orDie);
      if (stillIdle === undefined) return;
      yield* close(sandboxId);
    });

    /**
     * Hourly: closes the tunnels of sandboxes paused and unused for 12 hours, each in a job of its
     * own, and removes the tunnels at Cloudflare that no row names (their sandbox went while
     * removing them failed). A running sandbox keeps its tunnel: its connector would hold it open.
     */
    const closeIdle = Effect.fn("Tunnel.closeIdle")(function* () {
      if (Option.isNone(tunnelClient)) return;
      const idleSince = yield* idleSinceNow;
      const idleTunnels = yield* database
        .select({ id: tunnels.id, sandboxId: tunnels.sandboxId })
        .from(tunnels)
        .innerJoin(sandboxes, eq(sandboxes.id, tunnels.sandboxId))
        .where(isIdleSince(idleSince))
        .pipe(Effect.orDie);
      // Keyed by the run, so the next hour sends a close that failed every attempt again.
      const runKey = String(idleSince.getTime());
      yield* Effect.forEach(
        idleTunnels,
        ({ id, sandboxId }) =>
          outbox.enqueue(TunnelCloseJob, {
            queue: tunnelQueueOf(sandboxId),
            deduplicationKey: `${runKey}:${id}`,
            organizationId: null,
            payload: { sandboxId, tunnelId: id },
          }),
        { discard: true },
      );

      const labelled = yield* tunnelClient.value.labelledTunnels;
      if (labelled.length === 0) return;
      const recorded = yield* database
        .select({ label: tunnels.label })
        .from(tunnels)
        .where(
          inArray(
            tunnels.label,
            labelled.map(({ label }) => label),
          ),
        )
        .pipe(Effect.orDie);
      const recordedLabels = new Set(recorded.map(({ label }) => label));
      yield* Effect.forEach(
        labelled.filter(({ label }) => !recordedLabels.has(label)),
        ({ cloudflareTunnelId, label }) =>
          tunnelClient.value.remove(label, cloudflareTunnelId).pipe(
            Effect.catch((error) =>
              Effect.logWarning("A tunnel without a sandbox wasn't removed", {
                cloudflareTunnelId,
                error,
              }),
            ),
          ),
        { discard: true },
      );
    });

    return { open, markConnected, close, closeIfIdle, closeIdle, endpointOf };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(CircuitBreaker.layerStoreMemory()),
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(FetchHttpClient.layer),
  );
}
