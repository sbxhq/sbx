import * as D1 from "@distilled.cloud/cloudflare/d1";
import { type ServiceResourceId, Services } from "@sbx/contract";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
  takingOverOnFailure,
} from "../ServiceClient.ts";
import { ServiceError } from "../ServiceError.ts";
import {
  type CloudflareSettings,
  cloudflareAccount,
  isNamedBySbx,
  resourceNameOf,
} from "./cloudflareAccount.ts";

const D1Location = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  databaseId: Schema.String,
});
type D1Location = typeof D1Location.Type;

/** D1's permission groups take the whole account; Cloudflare can't scope one to a database. */
const D1_WRITE_PERMISSION = "D1 Write";

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(D1Location)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.D1,
        operation,
        "The resource's recorded location isn't a D1 database.",
      ),
    ),
  );

/** An empty D1 database per sandbox in the account, with a token for D1's HTTP API. */
export const D1Client = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.D1, CloudflareSettings, D1Location> => {
  const {
    asServiceCall,
    settingsOf,
    detect,
    settingChoices,
    checkTokens,
    rotateToken,
    deleteTokensNamed,
  } = cloudflareAccount(Services.D1, configuration);

  const check = (cloudflareSettings: CloudflareSettings) =>
    D1.listD1({ accountId: cloudflareSettings.account, perPage: 1 }).pipe(
      asServiceCall("check"),
      Effect.andThen(checkTokens("check", cloudflareSettings)),
    );

  const databaseExists = (operation: string, { accountId, databaseId }: D1Location) =>
    D1.getD1({ accountId, databaseId }).pipe(
      Effect.as(true),
      Effect.catchTag("DatabaseNotFound", () => Effect.succeed(false)),
      asServiceCall(operation),
    );

  const find = Effect.fnUntraced(function* (
    { account }: CloudflareSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = resourceNameOf(serviceResourceId);
    const { result: databases } = yield* D1.listD1({ accountId: account, name }).pipe(
      asServiceCall("find"),
    );
    const database = databases.find((candidate) => candidate.name === name);
    if (typeof database?.uuid !== "string") return Option.none();
    return Option.some({ accountId: account, name, databaseId: database.uuid });
  });

  const create = Effect.fnUntraced(function* (
    { account }: CloudflareSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = resourceNameOf(serviceResourceId);
    const database = yield* D1.createD1({ accountId: account, name }).pipe(
      asServiceCall("create", CREATE_TIMEOUT),
    );
    if (typeof database.uuid !== "string") {
      return yield* ServiceError.refused(
        Services.D1,
        "create",
        "Cloudflare made the database without its id.",
      );
    }
    return { accountId: account, name, databaseId: database.uuid };
  });

  const status = Effect.fnUntraced(function* (d1Location: D1Location) {
    if (yield* databaseExists("status", d1Location)) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Gone();
  });

  const credentials = Effect.fnUntraced(function* ({ accountId, name, databaseId }: D1Location) {
    const token = yield* rotateToken(
      accountId,
      name,
      D1_WRITE_PERMISSION,
      `com.cloudflare.api.account.${accountId}`,
    );
    return {
      accountId: Redacted.make(accountId),
      databaseId: Redacted.make(databaseId),
      databaseName: Redacted.make(name),
      token: token.value,
    };
  });

  const deleteDatabase = Effect.fnUntraced(function* (d1Location: D1Location) {
    const { accountId, name, databaseId } = d1Location;
    if (!isNamedBySbx(name)) {
      return yield* ServiceError.refused(
        Services.D1,
        "delete",
        `sbx didn't make the database ${name}, so it doesn't delete it.`,
      );
    }
    yield* deleteTokensNamed("delete", accountId, name);
    yield* D1.deleteD1({ accountId, databaseId }).pipe(
      Effect.catchTag("DatabaseNotFound", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.D1,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create: takingOverOnFailure(find, create),
    status,
    credentials,
    delete: deleteDatabase,
  };
};
