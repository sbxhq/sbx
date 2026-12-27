import * as OpenSearch from "@distilled.cloud/opensearch";
import {
  KEY_PART_SEPARATOR,
  type OpenSearchOptions,
  type AccountSettings,
  type ServiceResourceId,
  Services,
} from "@sbx/contract";
import * as Crypto from "node:crypto";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError, answerExcerpt, serviceCalls } from "../ServiceError.ts";

/** An account's one setting: the cluster's URL, which the person enters. */
const OpenSearchSettings = Schema.Struct({ url: Schema.String });
type OpenSearchSettings = typeof OpenSearchSettings.Type;

/** A resource is a role, a user and the indexes under a prefix, all named after it. */
const OpenSearchLocation = Schema.Struct({ url: Schema.String, name: Schema.String });
type OpenSearchLocation = typeof OpenSearchLocation.Type;

/**
 * What a sandbox's user may do, listed action by action: the action groups (`indices_all`,
 * `cluster_composite_ops`) include managing aliases, which outside OpenSearch's v4 privileges mode
 * is checked against the indexes only, so a sandbox could point the cluster's own alias names at
 * its indexes.
 */
const SANDBOX_CLUSTER_ACTIONS = [
  "indices:data/write/bulk",
  "indices:data/read/mget",
  "indices:data/read/msearch",
  "indices:data/read/mtv",
  "indices:data/read/scroll",
  "indices:data/read/scroll/clear",
];
const SANDBOX_INDEX_ACTIONS = [
  "indices:data/*",
  "indices:admin/create",
  "indices:admin/delete",
  "indices:admin/get",
  "indices:admin/mapping/put",
  "indices:admin/mappings/get",
  "indices:admin/settings/update",
  "indices:monitor/settings/get",
  "indices:admin/refresh*",
  "indices:monitor/*",
];

const resourceNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (resourceName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(resourceName);

const prefixOf = (resourceName: string) => `${resourceName}-`;

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(OpenSearchSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(Services.OpenSearch, operation, "Enter the cluster's URL.", "url"),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(OpenSearchLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.OpenSearch,
        operation,
        "The resource's recorded location isn't an OpenSearch prefix.",
      ),
    ),
  );

const ifThere = <A>(lookup: Effect.Effect<A, ServiceError>) =>
  lookup.pipe(
    Effect.as(true),
    Effect.catchIf(
      (serviceError) => serviceError.failure === "not-found",
      () => Effect.succeed(false),
    ),
  );

const ignoringMissing = (deleted: Effect.Effect<unknown, ServiceError>) =>
  deleted.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (serviceError) => serviceError.failure === "not-found",
      () => Effect.void,
    ),
  );

/**
 * A prefix per sandbox on a cluster the account names: a role that reaches only the indexes under
 * it, a user with that role, and clones of the indexes the recipe lists. Everything goes through
 * the cluster's REST API and its security plugin, with the account's user (basic auth), so it works
 * on any OpenSearch with that plugin on.
 */
export const OpenSearchClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.OpenSearch, OpenSearchSettings, OpenSearchLocation> => {
  const [username = "", password = ""] = Redacted.value(configuration.apiKey).split(
    KEY_PART_SEPARATOR,
  );

  /**
   * One call to a cluster, which is the account's own, so each gets its own circuit. A 403 is a
   * permission sbx's user lacks, not a wrong password, so it refuses the call instead of the key.
   */
  const call =
    (operation: string, clusterUrl: string, timeout?: Duration.Duration) =>
    <A, E extends Cause.YieldableError>(
      request: Effect.Effect<A, E, OpenSearch.Credentials | HttpClient.HttpClient>,
    ) =>
      request.pipe(
        Effect.catchIf(
          (error) => Predicate.isTagged(error, "Forbidden"),
          ({ message }) =>
            Effect.fail(
              ServiceError.refused(
                Services.OpenSearch,
                operation,
                `The cluster didn't let sbx's user do this; map it to the role the setup guide names. ${answerExcerpt(message)}`,
              ),
            ),
        ),
        serviceCalls(
          Services.OpenSearch,
          Context.make(
            OpenSearch.Credentials,
            Effect.succeed({
              endpoint: clusterUrl.replace(/\/+$/u, ""),
              auth: { type: "basic" as const, username, password: Redacted.make(password) },
            }),
          ).pipe(
            Context.add(HttpClient.HttpClient, configuration.httpClient),
            // The URL was checked to be public; a redirect could point anywhere, so none is followed.
            Context.add(FetchHttpClient.RequestInit, { redirect: "manual" }),
          ),
          {
            ...configuration.callGuards,
            circuitKey: `${configuration.callGuards.circuitKey}:${clusterUrl}`,
          },
        )(operation, timeout),
        // A cluster at an address the person entered writes what it likes into its answers.
        Effect.mapError(
          (serviceError) =>
            new ServiceError({
              serviceId: serviceError.serviceId,
              operation: serviceError.operation,
              failure: serviceError.failure,
              retryable: serviceError.retryable,
              message: answerExcerpt(serviceError.message),
              setting: serviceError.setting,
              retryAfterMilliseconds: serviceError.retryAfterMilliseconds,
            }),
        ),
      );

  const indexExists = (clusterUrl: string, index: string) =>
    ifThere(OpenSearch.indicesExists({ index }).pipe(call("create", clusterUrl)));

  const roleExists = (operation: string, { url, name }: OpenSearchLocation) =>
    ifThere(OpenSearch.securityGetRole({ role: name }).pipe(call(operation, url)));

  const setWriteBlock = (clusterUrl: string, index: string, write: boolean) =>
    OpenSearch.indicesPutSettingsByIndex({ index, blocks: { write } }).pipe(
      call("create", clusterUrl),
    );

  const cloneUnlessThere = Effect.fnUntraced(function* (
    clusterUrl: string,
    source: string,
    target: string,
  ) {
    if (yield* indexExists(clusterUrl, target)) return;
    yield* OpenSearch.indicesClone({
      index: source,
      target,
      settings: { "index.blocks.write": null },
    }).pipe(call("create", clusterUrl, CREATE_TIMEOUT));
  });

  /**
   * OpenSearch clones only an index that takes no writes, so the source is blocked for the moment
   * of the clone (and left blocked if it already was); the clone inherits the block, which it loses.
   * While sbx holds the block, an empty marker index says so, so a replay after a crash still lifts
   * it instead of reading it as the person's own.
   */
  const cloneIndex = Effect.fnUntraced(function* (
    clusterUrl: string,
    source: string,
    target: string,
  ) {
    const marker = `${target}.sbx-blocking`;
    const blockedBySbx = yield* indexExists(clusterUrl, marker);
    if (!blockedBySbx && (yield* indexExists(clusterUrl, target))) return;
    const sourceSettings = yield* OpenSearch.indicesGetSettingsByIndex({ index: source }).pipe(
      call("create", clusterUrl),
      // The security plugin answers 403 for an index the role doesn't list, missing or not.
      Effect.catchIf(
        (serviceError) =>
          serviceError.failure === "not-found" || serviceError.failure === "rejected",
        () =>
          Effect.fail(
            ServiceError.refused(
              Services.OpenSearch,
              "create",
              `sbx's user can't read the index ${source}: the cluster has none, or sbx's role doesn't list it.`,
            ),
          ),
      ),
    );
    const wasBlocked =
      !blockedBySbx &&
      Record.values(sourceSettings).some(
        (indexState) => String(indexState?.settings?.index?.blocks?.write) === "true",
      );
    if (wasBlocked) {
      // The block may be another sandbox's, lifted while this clone runs: its next try blocks itself.
      return yield* cloneUnlessThere(clusterUrl, source, target).pipe(
        Effect.mapError((serviceError) => {
          if (serviceError.failure !== "rejected") return serviceError;
          return new ServiceError({
            serviceId: Services.OpenSearch,
            operation: "create",
            failure: "unavailable",
            retryable: true,
            message: serviceError.message,
          });
        }),
      );
    }
    if (!blockedBySbx) {
      yield* OpenSearch.indicesCreate({
        index: marker,
        settings: { number_of_shards: 1, number_of_replicas: 0 },
      }).pipe(call("create", clusterUrl));
    }
    yield* setWriteBlock(clusterUrl, source, true);
    yield* cloneUnlessThere(clusterUrl, source, target).pipe(
      Effect.ensuring(
        setWriteBlock(clusterUrl, source, false).pipe(
          Effect.andThen(
            ignoringMissing(
              OpenSearch.indicesDelete({ index: marker }).pipe(call("create", clusterUrl)),
            ),
          ),
          Effect.ignore,
        ),
      ),
    );
  });

  const check = ({ url }: OpenSearchSettings) =>
    OpenSearch.securityGetRoles({}).pipe(call("check", url), Effect.asVoid);

  const find = Effect.fnUntraced(function* (
    { url }: OpenSearchSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { url, name: resourceNameOf(serviceResourceId) };
    if (yield* roleExists("find", location)) return Option.some(location);
    return Option.none();
  });

  /** The user goes first, so nothing reaches the indexes while they go, and the role last. */
  const deletePrefix = Effect.fnUntraced(function* ({ url, name }: OpenSearchLocation) {
    if (!isNamedBySbx(name)) {
      return yield* ServiceError.refused(
        Services.OpenSearch,
        "delete",
        `sbx didn't make ${name}, so it doesn't delete it.`,
      );
    }
    yield* ignoringMissing(
      OpenSearch.securityDeleteUser({ username: name }).pipe(call("delete", url)),
    );
    yield* ignoringMissing(
      OpenSearch.securityDeleteRoleMapping({ role: name }).pipe(call("delete", url)),
    );
    // Named one by one: a cluster may refuse deleting indexes by a wildcard.
    const indexes = yield* OpenSearch.indicesGetSettingsByIndex({
      index: `${prefixOf(name)}*`,
      expand_wildcards: "all",
    }).pipe(call("delete", url), Effect.map(Record.keys));
    for (const index of indexes) {
      yield* ignoringMissing(OpenSearch.indicesDelete({ index }).pipe(call("delete", url)));
    }
    yield* ignoringMissing(OpenSearch.securityDeleteRole({ role: name }).pipe(call("delete", url)));
  });

  /**
   * The role goes last, so `find` finds a resource only once its clones are there. A create that
   * fails takes its clones with it, so a refused resource holds nothing on the cluster.
   */
  const create = Effect.fnUntraced(function* (
    { url }: OpenSearchSettings,
    serviceResourceId: ServiceResourceId,
    { from = [] }: OpenSearchOptions,
  ) {
    const name = resourceNameOf(serviceResourceId);
    yield* Effect.gen(function* () {
      for (const source of from) yield* cloneIndex(url, source, `${prefixOf(name)}${source}`);
      yield* OpenSearch.securityCreateRole({
        role: name,
        description: "Made by sbx for one sandbox",
        cluster_permissions: SANDBOX_CLUSTER_ACTIONS,
        index_permissions: [
          { index_patterns: [`${prefixOf(name)}*`], allowed_actions: SANDBOX_INDEX_ACTIONS },
        ],
      }).pipe(call("create", url));
    }).pipe(Effect.onError(() => Effect.ignore(deletePrefix({ url, name }))));
    return { url, name };
  });

  const status = Effect.fnUntraced(function* (openSearchLocation: OpenSearchLocation) {
    if (yield* roleExists("status", openSearchLocation)) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Gone();
  });

  /** Each call gives the user a new password, so the outputs always hold one that works. */
  const credentials = Effect.fnUntraced(function* ({ url, name }: OpenSearchLocation) {
    // The suffix meets password policies that ask for each kind of character, as AWS's does.
    const userPassword = Redacted.make(`${Crypto.randomBytes(24).toString("base64url")}Aa1!`);
    yield* OpenSearch.securityCreateUser({
      username: name,
      password: userPassword,
      description: "Made by sbx for one sandbox",
    }).pipe(call("credentials", url));
    yield* OpenSearch.securityCreateRoleMapping({ role: name, users: [name] }).pipe(
      call("credentials", url),
    );
    return {
      url: Redacted.make(url),
      username: Redacted.make(name),
      password: userPassword,
      indexPrefix: Redacted.make(prefixOf(name)),
    };
  });

  return {
    serviceId: Services.OpenSearch,
    settingsOf,
    locationOf,
    check,
    detect: Effect.succeed({}),
    settingChoices: () => Effect.succeed([]),
    find,
    create,
    status,
    credentials,
    delete: deletePrefix,
  };
};
