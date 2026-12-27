import * as Meilisearch from "@distilled.cloud/meilisearch";
import { type AccountSettings, type ServiceResourceId, Services } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

/** An account's one setting: the URL of its Meilisearch, which the person enters. */
const MeilisearchSettings = Schema.Struct({ url: Schema.String });
type MeilisearchSettings = typeof MeilisearchSettings.Type;

/** A resource is a key named after it, and the indexes under its prefix. */
const MeilisearchLocation = Schema.Struct({ url: Schema.String, name: Schema.String });
type MeilisearchLocation = typeof MeilisearchLocation.Type;

const PAGE_SIZE = 100;

/**
 * Everything a key needs for its own indexes, and nothing global: without `keys.*`, `dumps.*` or
 * `snapshots.*` it can't make itself a wider key or read other indexes through a dump.
 */
const RESOURCE_ACTIONS: ReadonlyArray<Meilisearch.Action> = [
  "search",
  "documents.*",
  "indexes.*",
  "settings.*",
  "tasks.get",
  "stats.get",
  "version",
];

const resourceNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (resourceName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(resourceName);

const prefixOf = (resourceName: string) => `${resourceName}-`;

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(MeilisearchSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(Services.Meilisearch, operation, "Enter the Meilisearch URL.", "url"),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(MeilisearchLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Meilisearch,
        operation,
        "The resource's recorded location isn't a Meilisearch prefix.",
      ),
    ),
  );

/**
 * A prefix per sandbox on the Meilisearch the account names: a key that reaches only the indexes
 * under it. The account's key must be able to manage keys (the master key or the default admin key).
 */
export const MeilisearchClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Meilisearch, MeilisearchSettings, MeilisearchLocation> => {
  // Every account is its own Meilisearch, so each gets its own circuit.
  const callsTo = (url: string) =>
    serviceCalls(
      Services.Meilisearch,
      Context.make(
        Meilisearch.Credentials,
        Effect.succeed({ apiKey: configuration.apiKey, apiBaseUrl: url.replace(/\/+$/u, "") }),
      ).pipe(
        Context.add(HttpClient.HttpClient, configuration.httpClient),
        // The URL was checked to be public; a redirect could point anywhere, so none is followed.
        Context.add(FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
      { ...configuration.callGuards, circuitKey: `${configuration.callGuards.circuitKey}:${url}` },
    );

  const keysNamed = Effect.fnUntraced(function* (operation: string, url: string, name: string) {
    const named: Array<Meilisearch.KeyView> = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = yield* Meilisearch.listApiKeys({ offset, limit: PAGE_SIZE }).pipe(
        callsTo(url)(operation),
      );
      named.push(...page.results.filter((key) => key.name === name));
      if (offset + PAGE_SIZE >= page.total) return named;
    }
  });

  const check = ({ url }: MeilisearchSettings) =>
    Meilisearch.listApiKeys({ limit: 1 }).pipe(callsTo(url)("check"), Effect.asVoid);

  const find = Effect.fnUntraced(function* (
    { url }: MeilisearchSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { url, name: resourceNameOf(serviceResourceId) };
    const keys = yield* keysNamed("find", url, location.name);
    if (keys.length > 0) return Option.some(location);
    return Option.none();
  });

  const create = Effect.fnUntraced(function* (
    { url }: MeilisearchSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = resourceNameOf(serviceResourceId);
    yield* Meilisearch.createApiKey({
      name,
      description: "Made by sbx for one sandbox",
      actions: [...RESOURCE_ACTIONS],
      indexes: [`${prefixOf(name)}*`],
      expiresAt: null,
    }).pipe(callsTo(url)("create"));
    return { url, name };
  });

  const status = Effect.fnUntraced(function* ({ url, name }: MeilisearchLocation) {
    const keys = yield* keysNamed("status", url, name);
    if (keys.length > 0) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Gone();
  });

  const credentials = Effect.fnUntraced(function* ({ url, name }: MeilisearchLocation) {
    const [key] = yield* keysNamed("credentials", url, name);
    if (key === undefined) {
      return yield* ServiceError.refused(Services.Meilisearch, "credentials", "The key is gone.");
    }
    return {
      url: Redacted.make(url),
      apiKey: Redacted.make(key.key),
      indexPrefix: Redacted.make(prefixOf(name)),
    };
  });

  /** The key goes first, so nothing reaches the indexes while they go. */
  const deletePrefix = Effect.fnUntraced(function* ({ url, name }: MeilisearchLocation) {
    if (!isNamedBySbx(name)) {
      return yield* ServiceError.refused(
        Services.Meilisearch,
        "delete",
        `sbx didn't make ${name}, so it doesn't delete it.`,
      );
    }
    for (const { uid } of yield* keysNamed("delete", url, name)) {
      yield* Meilisearch.deleteApiKey({ key: uid }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        callsTo(url)("delete"),
      );
    }
    const indexes: Array<string> = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = yield* Meilisearch.listIndexes({ offset, limit: PAGE_SIZE }).pipe(
        callsTo(url)("delete"),
      );
      indexes.push(
        ...page.results.map(({ uid }) => uid).filter((uid) => uid.startsWith(prefixOf(name))),
      );
      if (offset + PAGE_SIZE >= page.total) break;
    }
    for (const index of indexes) {
      yield* Meilisearch.deleteIndex({ index_uid: index }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        callsTo(url)("delete"),
      );
    }
  });

  return {
    serviceId: Services.Meilisearch,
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
