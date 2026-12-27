import * as Turbopuffer from "@distilled.cloud/turbopuffer";
import {
  type AccountSettings,
  type ServiceResourceId,
  Services,
  type TurbopufferOptions,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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

/** An account's one setting: its region's API URL, which namespaces live and branch in. */
const TurbopufferSettings = Schema.Struct({ region: Schema.String });
type TurbopufferSettings = typeof TurbopufferSettings.Type;

/** The resource's prefix, and the branches it was made with, comma-separated. */
const TurbopufferLocation = Schema.Struct({
  region: Schema.String,
  name: Schema.String,
  branches: Schema.String,
});
type TurbopufferLocation = typeof TurbopufferLocation.Type;

const PAGE_SIZE = 1000;

const resourceNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (resourceName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(resourceName);

const prefixOf = (resourceName: string) => `${resourceName}-`;

const branchesOf = ({ branches }: TurbopufferLocation) => branches.split(",").filter(Boolean);

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(TurbopufferSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Turbopuffer,
        operation,
        "Choose the region sbx branches namespaces in.",
        "region",
      ),
    ),
  );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(TurbopufferLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Turbopuffer,
        operation,
        "The resource's recorded location isn't a turbopuffer prefix.",
      ),
    ),
  );

/**
 * A copy-on-write branch per sandbox of each namespace the recipe names, under the resource's
 * prefix. turbopuffer's keys reach every namespace of their organization, so the sandbox gets the
 * account's key: an organization of its own keeps production out of reach.
 */
export const TurbopufferClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Turbopuffer, TurbopufferSettings, TurbopufferLocation> => {
  // Each region is its own endpoint, so each gets its own circuit.
  const callsTo = (region: string) =>
    serviceCalls(
      Services.Turbopuffer,
      Context.make(
        Turbopuffer.Credentials,
        Effect.succeed({ apiKey: configuration.apiKey, apiBaseUrl: region }),
      ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
      {
        ...configuration.callGuards,
        circuitKey: `${configuration.callGuards.circuitKey}:${region}`,
      },
    );

  const namespacesUnder = Effect.fnUntraced(function* (
    operation: string,
    region: string,
    prefix: string,
  ) {
    const namespaces: Array<string> = [];
    let cursor: string | undefined;
    do {
      const page = yield* Turbopuffer.listNamespaces({ prefix, cursor, page_size: PAGE_SIZE }).pipe(
        callsTo(region)(operation),
      );
      namespaces.push(...(page.namespaces ?? []).map(({ id }) => id));
      cursor = page.next_cursor;
    } while (cursor !== undefined && cursor !== "");
    return namespaces;
  });

  const check = ({ region }: TurbopufferSettings) =>
    Turbopuffer.listNamespaces({ page_size: 1 }).pipe(callsTo(region)("check"), Effect.asVoid);

  /** What an earlier attempt branched; a branch that is there is never made again. */
  const find = Effect.fnUntraced(function* (
    { region }: TurbopufferSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = resourceNameOf(serviceResourceId);
    const branched = yield* namespacesUnder("find", region, prefixOf(name));
    if (branched.length === 0) return Option.none();
    const branches = branched.map((namespace) => namespace.slice(prefixOf(name).length));
    return Option.some({ region, name, branches: branches.join(",") });
  });

  const branchMissing = Effect.fnUntraced(function* (
    operation: string,
    region: string,
    name: string,
    from: ReadonlyArray<string>,
  ) {
    const branched = yield* namespacesUnder(operation, region, prefixOf(name));
    for (const source of from) {
      const namespace = `${prefixOf(name)}${source}`;
      if (branched.includes(namespace)) continue;
      yield* Turbopuffer.updateNamespace({
        namespace,
        branch_from_namespace: { source_namespace: source },
      }).pipe(callsTo(region)(operation));
    }
  });

  /** A create that fails takes its branches with it, so a refused resource holds nothing. */
  const create = Effect.fnUntraced(function* (
    { region }: TurbopufferSettings,
    serviceResourceId: ServiceResourceId,
    { from }: TurbopufferOptions,
  ) {
    const name = resourceNameOf(serviceResourceId);
    yield* branchMissing("create", region, name, from).pipe(
      Effect.onError(() => Effect.ignore(deletePrefix({ region, name, branches: from.join(",") }))),
    );
    return { region, name, branches: from.join(",") };
  });

  const status = Effect.fnUntraced(function* (turbopufferLocation: TurbopufferLocation) {
    const { region, name } = turbopufferLocation;
    const branched = yield* namespacesUnder("status", region, prefixOf(name));
    const expected = branchesOf(turbopufferLocation).map((branch) => `${prefixOf(name)}${branch}`);
    if (expected.every((namespace) => branched.includes(namespace))) {
      return ResourceStatusAtService.Ready();
    }
    if (branched.length === 0) return ResourceStatusAtService.Gone();
    return ResourceStatusAtService.Creating();
  });

  /**
   * `find` records what an earlier attempt branched, which may be only some of the namespaces; the
   * rest are branched here, before the app starts.
   */
  const credentials = Effect.fnUntraced(function* (
    { region, name }: TurbopufferLocation,
    { from }: TurbopufferOptions,
  ) {
    yield* branchMissing("credentials", region, name, from);
    return {
      apiKey: configuration.apiKey,
      baseUrl: Redacted.make(region),
      namespacePrefix: Redacted.make(prefixOf(name)),
    };
  });

  /** Every namespace under the prefix goes, the app's own as well as the branches. */
  const deletePrefix = Effect.fnUntraced(function* ({ region, name }: TurbopufferLocation) {
    if (!isNamedBySbx(name)) {
      return yield* ServiceError.refused(
        Services.Turbopuffer,
        "delete",
        `sbx didn't make ${name}, so it doesn't delete it.`,
      );
    }
    for (const namespace of yield* namespacesUnder("delete", region, prefixOf(name))) {
      yield* Turbopuffer.deleteNamespace({ namespace }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        callsTo(region)("delete"),
      );
    }
  });

  return {
    serviceId: Services.Turbopuffer,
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
