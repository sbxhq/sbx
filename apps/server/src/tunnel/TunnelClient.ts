import * as Credentials from "@distilled.cloud/cloudflare/Credentials";
import * as Dns from "@distilled.cloud/cloudflare/dns";
import * as Tunnels from "@distilled.cloud/cloudflare/tunnels";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { externalCalls } from "../external/calls.ts";
import { TunnelError } from "./errors.ts";

/**
 * Cloudflare's errors that some operations declare as their own, without the category the call
 * layer reads, so they would count as `unknown`.
 */
const NotFoundTag = Schema.Literals(["RecordNotFound", "TunnelNotFound", "TunnelTokenNotFound"]);

const ownErrorOf =
  (operation: string) =>
  <E extends Cause.YieldableError & { readonly _tag: string }>(error: E) => {
    if (Schema.is(NotFoundTag)(error._tag)) {
      return new TunnelError({
        operation,
        failure: "not-found",
        retryable: false,
        message: error.message,
      });
    }
    // The DNS operations' own 403, which Cloudflare answers for a token without the zone.
    // oxlint-disable-next-line sbx/no-hand-written-tags -- distilled's Cloudflare error types don't list Forbidden, so no helper can name it
    if (error._tag === "Forbidden") {
      return new TunnelError({
        operation,
        failure: "unauthorized",
        retryable: false,
        message: error.message,
      });
    }
    return error;
  };

const ignoreNotFound = <A, R>(call: Effect.Effect<A, TunnelError, R>) =>
  call.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (error) => error.failure === "not-found",
      () => Effect.void,
    ),
  );

/**
 * Cloudflare's tunnels and DNS for one stage: its tunnels are named `sbx.<preview domain>.<label>`
 * in the account, and their hostnames `t-<label>-<port>.<preview domain>` in the preview zone.
 */
export const TunnelClient = (configuration: {
  readonly apiToken: Redacted.Redacted;
  readonly accountId: string;
  readonly zoneId: string;
  readonly previewDomain: string;
  readonly httpClient: HttpClient.HttpClient;
  readonly circuitBreaker: CircuitBreaker.CircuitBreaker;
}) => {
  const { accountId, zoneId, previewDomain } = configuration;
  const namePrefix = `sbx.${previewDomain}.`;

  const asExternalCall = externalCalls({
    name: "Tunnel",
    context: Context.make(
      Credentials.Credentials,
      Effect.succeed(Credentials.apiTokenCredentials({ apiToken: configuration.apiToken })),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    callGuards: {
      circuitBreaker: configuration.circuitBreaker,
      circuitKey: "tunnel",
      whenUnauthorized: Effect.logError("Cloudflare refused sbx's tunnel token"),
    },
    failWith: (details) => new TunnelError(details),
    isOwnError: Schema.is(TunnelError),
  });

  const asCall =
    (operation: string) =>
    <A, E extends Cause.YieldableError & { readonly _tag: string }>(
      call: Effect.Effect<A, E, Credentials.Credentials | HttpClient.HttpClient>,
    ) =>
      asExternalCall(operation)(call.pipe(Effect.mapError(ownErrorOf(operation))));

  const hostnameOf = (label: string, port: number) => `t-${label}-${port}.${previewDomain}`;

  const recordsOf = (label: string) =>
    Dns.listRecords
      .items({ zoneId, name: { startswith: `t-${label}-` } })
      .pipe(Stream.runCollect, asCall("listRecords"));

  const deleteRecords = (records: ReadonlyArray<{ readonly id: string }>) =>
    Effect.forEach(
      records,
      (record) =>
        Dns.deleteRecord({ zoneId, dnsRecordId: record.id }).pipe(
          asCall("deleteRecord"),
          ignoreNotFound,
        ),
      { discard: true },
    );

  /** The label's tunnel, found by its name after a crash between making and recording it. */
  const ensureTunnel = Effect.fnUntraced(function* (label: string) {
    const name = `${namePrefix}${label}`;
    const namedTunnels = yield* Tunnels.listTunnels({
      accountId,
      name,
      isDeleted: false,
    }).pipe(asCall("listTunnels"));
    const existingId = namedTunnels.result.find((listed) => listed.name === name)?.id;
    if (existingId !== undefined && existingId !== null) return existingId;
    const createdTunnel = yield* Tunnels.createTunnel({
      accountId,
      name,
      configSrc: "cloudflare",
    }).pipe(asCall("createTunnel"));
    if (createdTunnel.id === undefined || createdTunnel.id === null) {
      return yield* new TunnelError({
        operation: "createTunnel",
        failure: "unknown",
        retryable: true,
        message: "Cloudflare answered without the tunnel's id.",
      });
    }
    return createdTunnel.id;
  });

  /**
   * Routes a hostname per port to that port in the VM, and only those, then makes the zone's
   * records match. The app gets `Host: localhost:<port>`, which every dev server's host check lets
   * in. Fails as `not-found` when the tunnel is gone.
   */
  const route = Effect.fnUntraced(function* (
    cloudflareTunnelId: string,
    label: string,
    ports: ReadonlyArray<number>,
  ) {
    yield* Tunnels.updateConfig({
      accountId,
      tunnelId: cloudflareTunnelId,
      config: {
        ingress: [
          ...ports.map((port) => ({
            hostname: hostnameOf(label, port),
            service: `http://localhost:${port}`,
            originRequest: { httpHostHeader: `localhost:${port}` },
          })),
          { service: "http_status:404" },
        ],
      },
    }).pipe(asCall("configureTunnel"));
    const records = yield* recordsOf(label);
    const wanted = new Set(ports.map((port) => hostnameOf(label, port)));
    const target = `${cloudflareTunnelId}.cfargotunnel.com`;
    // A record pointing at a tunnel made again under the same label is replaced too.
    yield* deleteRecords(
      records.filter((record) => !wanted.has(record.name) || record.content !== target),
    );
    const keptNames = new Set(
      records.filter((record) => record.content === target).map((record) => record.name),
    );
    yield* Effect.forEach(
      [...wanted].filter((hostname) => !keptNames.has(hostname)),
      (hostname) =>
        Dns.createRecord({
          zoneId,
          name: hostname,
          type: "CNAME",
          content: target,
          proxied: true,
          ttl: 1,
        }).pipe(asCall("createRecord")),
      { discard: true },
    );
  });

  const connectorToken = (cloudflareTunnelId: string) =>
    Tunnels.getToken({ accountId, tunnelId: cloudflareTunnelId }).pipe(
      asCall("connectorToken"),
      Effect.map(Redacted.make),
    );

  /**
   * The tunnel first, so a failure leaves no tunnel pointing at removed hostnames; a tunnel with a
   * connector still attached can't be deleted. What is gone already counts as deleted.
   */
  const remove = Effect.fnUntraced(function* (label: string, cloudflareTunnelId: string | null) {
    if (cloudflareTunnelId !== null) {
      yield* Tunnels.cleanupConnection({
        accountId,
        tunnelId: cloudflareTunnelId,
      }).pipe(asCall("deleteTunnelConnections"), ignoreNotFound);
      yield* Tunnels.deleteTunnel({ accountId, tunnelId: cloudflareTunnelId }).pipe(
        asCall("deleteTunnel"),
        ignoreNotFound,
      );
    }
    yield* deleteRecords(yield* recordsOf(label));
  });

  const labelledTunnels = Tunnels.listTunnels
    .items({ accountId, includePrefix: namePrefix, isDeleted: false })
    .pipe(
      Stream.runCollect,
      asCall("listTunnels"),
      Effect.map((listed) =>
        listed.flatMap(({ id, name }) => {
          if (id === undefined || id === null || !name?.startsWith(namePrefix)) return [];
          return [{ cloudflareTunnelId: id, label: name.slice(namePrefix.length) }];
        }),
      ),
    );

  return { hostnameOf, ensureTunnel, route, connectorToken, remove, labelledTunnels };
};
