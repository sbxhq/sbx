import * as Accounts from "@distilled.cloud/cloudflare/accounts";
import * as Credentials from "@distilled.cloud/cloudflare/Credentials";
import { type AccountSettings, type ServiceId, type ServiceResourceId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { CallGuards } from "../../../external/calls.ts";
import { ServiceError, serviceCalls } from "../ServiceError.ts";

const TOKEN_PAGE_SIZE = 50;

/** A Cloudflare account's one setting: the account each sandbox's resource is made in. */
export const CloudflareSettings = Schema.Struct({ account: Schema.String });
export type CloudflareSettings = typeof CloudflareSettings.Type;

/** A resource is named `sbx-` and its resource id's random part, which nothing else is called. */
export const resourceNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

export const isNamedBySbx = (resourceName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(resourceName);

/**
 * What R2 and D1 share: an account-owned API token, the account it picks, and the API tokens sbx
 * makes in that account for each resource. Cloudflare shows a token's value only when it makes it,
 * so a resource's token is made again by `credentials`, under the resource's name, and the others
 * of that name deleted.
 */
export const cloudflareAccount = (
  serviceId: ServiceId,
  configuration: {
    readonly apiKey: Redacted.Redacted;
    readonly baseUrl: string | null;
    readonly httpClient: HttpClient.HttpClient;
    readonly callGuards: CallGuards;
  },
) => {
  const asServiceCall = serviceCalls(
    serviceId,
    Context.make(
      Credentials.Credentials,
      Effect.succeed(
        Credentials.apiTokenCredentials({
          apiToken: configuration.apiKey,
          apiBaseUrl: configuration.baseUrl ?? Credentials.DEFAULT_API_BASE_URL,
        }),
      ),
    ).pipe(Context.add(HttpClient.HttpClient, configuration.httpClient)),
    configuration.callGuards,
  );

  const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
    Schema.decodeUnknownEffect(CloudflareSettings)(serviceAccountSettings).pipe(
      Effect.mapError(() =>
        ServiceError.refused(
          serviceId,
          operation,
          "Choose the Cloudflare account sbx makes resources in.",
          "account",
        ),
      ),
    );

  const accounts = Accounts.listAccounts({}).pipe(
    Effect.map(({ result: cloudflareAccounts }) => cloudflareAccounts),
    asServiceCall("listAccounts"),
  );

  const detect = accounts.pipe(
    Effect.map((tokenAccounts) => {
      const [onlyAccount] = tokenAccounts;
      if (tokenAccounts.length !== 1 || onlyAccount === undefined) return {};
      return { account: onlyAccount.id };
    }),
  );

  const settingChoices = (setting: string) => {
    if (setting !== "account") return Effect.succeed([]);
    return accounts.pipe(
      Effect.map((tokenAccounts) =>
        tokenAccounts.map(({ id, name }) => ({ value: id, label: name })),
      ),
    );
  };

  /** Listing the account's tokens needs the permission sbx makes them with, so it checks both. */
  const checkTokens = (operation: string, { account }: CloudflareSettings) =>
    Accounts.listTokens({ accountId: account, perPage: 1 }).pipe(
      Effect.asVoid,
      asServiceCall(operation),
    );

  const tokensNamed = Effect.fnUntraced(function* (
    operation: string,
    accountId: string,
    name: string,
  ) {
    const named: Array<string> = [];
    for (let page = 1; ; page += 1) {
      const { result: tokens } = yield* Accounts.listTokens({
        accountId,
        page,
        perPage: TOKEN_PAGE_SIZE,
      }).pipe(asServiceCall(operation));
      for (const token of tokens) {
        if (token.name === name && typeof token.id === "string") named.push(token.id);
      }
      if (tokens.length < TOKEN_PAGE_SIZE) return named;
    }
  });

  const deleteTokensNamed = Effect.fnUntraced(function* (
    operation: string,
    accountId: string,
    name: string,
    keep?: string,
  ) {
    const named = yield* tokensNamed(operation, accountId, name);
    yield* Effect.forEach(
      named.filter((tokenId) => tokenId !== keep),
      (tokenId) =>
        Accounts.deleteToken({ accountId, tokenId }).pipe(
          Effect.catchTag("TokenNotFound", () => Effect.void),
          asServiceCall(operation),
        ),
      { discard: true },
    );
  });

  /**
   * A new token under the resource's name with one permission group on one resource, then the
   * earlier ones of that name deleted.
   */
  const rotateToken = Effect.fnUntraced(function* (
    accountId: string,
    name: string,
    permissionGroupName: string,
    resource: string,
  ) {
    const groups = yield* Accounts.listTokenPermissionGroups({
      accountId,
      name: permissionGroupName,
    }).pipe(asServiceCall("credentials"));
    const group = groups.find((candidate) => candidate.name === permissionGroupName);
    if (typeof group?.id !== "string") {
      return yield* ServiceError.refused(
        serviceId,
        "credentials",
        `Cloudflare has no permission group named ${permissionGroupName}.`,
      );
    }
    const token = yield* Accounts.createToken({
      accountId,
      name,
      policies: [
        { effect: "allow", permissionGroups: [{ id: group.id }], resources: { [resource]: "*" } },
      ],
    }).pipe(asServiceCall("credentials"));
    if (typeof token.id !== "string" || !Redacted.isRedacted(token.value)) {
      return yield* ServiceError.refused(
        serviceId,
        "credentials",
        "Cloudflare made the token without its value.",
      );
    }
    yield* deleteTokensNamed("credentials", accountId, name, token.id);
    return { id: token.id, value: token.value };
  });

  return {
    asServiceCall,
    settingsOf,
    detect,
    settingChoices,
    checkTokens,
    rotateToken,
    deleteTokensNamed,
  };
};
