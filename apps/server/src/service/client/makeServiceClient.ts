import {
  type AccountSettings,
  type ServiceId,
  ServiceRecipes,
  Services,
  openSettingsOf,
  settingsLeftOpen,
  settingsWithRecipe,
} from "@sbx/contract";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { CallGuards } from "../../external/calls.ts";
import { D1Client } from "./cloudflare/D1Client.ts";
import { R2Client } from "./cloudflare/R2Client.ts";
import { DopplerClient } from "./doppler/DopplerClient.ts";
import { InfisicalClient } from "./infisical/InfisicalClient.ts";
import { MeilisearchClient } from "./meilisearch/MeilisearchClient.ts";
import { NeonClient } from "./neon/NeonClient.ts";
import { OpenSearchClient } from "./opensearch/OpenSearchClient.ts";
import { OpenRouterClient } from "./openrouter/OpenRouterClient.ts";
import { PlanetScaleClient } from "./planetscale/PlanetScaleClient.ts";
import type {
  AnyServiceClient,
  ServiceClient,
  ServiceLocation,
  StoredServiceOptions,
} from "./ServiceClient.ts";
import { ServiceError } from "./ServiceError.ts";
import { SupabaseClient } from "./supabase/SupabaseClient.ts";
import { TinybirdClient } from "./tinybird/TinybirdClient.ts";
import { TurbopufferClient } from "./turbopuffer/TurbopufferClient.ts";
import { TursoClient } from "./turso/TursoClient.ts";
import { UpstashClient } from "./upstash/UpstashClient.ts";

/**
 * Settings, locations and options come in as stored: settings and locations are decoded by the
 * service's own client, options by its recipe definition, before the client sees them.
 */
const withStoredShapes = <Id extends ServiceId, Settings, Location extends ServiceLocation>(
  serviceClient: ServiceClient<Id, Settings, Location>,
): AnyServiceClient => {
  const optionsOf = (operation: string, storedServiceOptions: StoredServiceOptions) =>
    Schema.decodeEffect(ServiceRecipes[serviceClient.serviceId].options)(storedServiceOptions).pipe(
      Effect.mapError(({ message }) =>
        ServiceError.refused(
          serviceClient.serviceId,
          operation,
          `The recipe's options aren't valid: ${message}`,
        ),
      ),
    );
  /** The account's settings with the ones the recipe names, decoded to the service's own. */
  const settingsFor = Effect.fnUntraced(function* (
    operation: string,
    accountSettings: AccountSettings,
    storedServiceOptions: StoredServiceOptions,
  ) {
    const settings = settingsWithRecipe(
      serviceClient.serviceId,
      accountSettings,
      storedServiceOptions,
    );
    if (Result.isFailure(settings)) {
      return yield* ServiceError.refused(
        serviceClient.serviceId,
        operation,
        settings.failure.message,
        settings.failure.setting,
      );
    }
    return yield* serviceClient.settingsOf(operation, settings.success);
  });
  const check = Effect.fnUntraced(function* (accountSettings: AccountSettings) {
    const [firstLeftOpen] = settingsLeftOpen(serviceClient.serviceId, accountSettings);
    if (firstLeftOpen === undefined) {
      yield* serviceClient.check(yield* serviceClient.settingsOf("check", accountSettings));
      return;
    }
    // With a setting left open there is no whole place to look up: what the account picked before
    // it has to be among what the key reaches, and listing the open one tests the key.
    for (const setting of Object.keys(openSettingsOf(serviceClient.serviceId))) {
      const settingChoices = yield* serviceClient.settingChoices(setting, accountSettings);
      if (setting === firstLeftOpen.setting) return;
      if (settingChoices.some(({ value }) => value === accountSettings[setting])) continue;
      return yield* new ServiceError({
        serviceId: serviceClient.serviceId,
        operation: "check",
        failure: "not-found",
        retryable: false,
        message: `The key can't see the account's ${setting}.`,
        setting,
      });
    }
  });
  return {
    serviceId: serviceClient.serviceId,
    check,
    detect: serviceClient.detect,
    settingChoices: serviceClient.settingChoices,
    find: (settings, serviceResourceId, options) =>
      settingsFor("find", settings, options).pipe(
        Effect.flatMap((serviceSettings) => serviceClient.find(serviceSettings, serviceResourceId)),
        Effect.map(Option.map((location): ServiceLocation => location)),
      ),
    create: (settings, serviceResourceId, options) =>
      Effect.all([settingsFor("create", settings, options), optionsOf("create", options)]).pipe(
        Effect.flatMap(([serviceSettings, serviceOptions]) =>
          serviceClient.create(serviceSettings, serviceResourceId, serviceOptions),
        ),
      ),
    status: (serviceLocation) =>
      serviceClient
        .locationOf("status", serviceLocation)
        .pipe(Effect.flatMap(serviceClient.status)),
    credentials: (serviceLocation, options) =>
      Effect.all([
        serviceClient.locationOf("credentials", serviceLocation),
        optionsOf("credentials", options),
      ]).pipe(
        Effect.flatMap(([location, serviceOptions]) =>
          serviceClient.credentials(location, serviceOptions),
        ),
      ),
    delete: (serviceLocation) =>
      serviceClient
        .locationOf("delete", serviceLocation)
        .pipe(Effect.flatMap(serviceClient.delete)),
  };
};

/**
 * The registry of service clients: everything that differs between services lives in their folder
 * (`client/<id>/`), and adding one is a folder and a case here.
 */
export const makeServiceClient = (
  serviceId: ServiceId,
  serviceAccount: {
    readonly apiKey: Redacted.Redacted;
    readonly baseUrl: string | null;
    readonly httpClient: HttpClient.HttpClient;
    readonly callGuards: CallGuards;
  },
): AnyServiceClient => {
  switch (serviceId) {
    case Services.Neon:
      return withStoredShapes(NeonClient(serviceAccount));
    case Services.PlanetScale:
      return withStoredShapes(PlanetScaleClient(serviceAccount));
    case Services.Tinybird:
      return withStoredShapes(TinybirdClient(serviceAccount));
    case Services.Infisical:
      return withStoredShapes(InfisicalClient(serviceAccount));
    case Services.Supabase:
      return withStoredShapes(SupabaseClient(serviceAccount));
    case Services.Upstash:
      return withStoredShapes(UpstashClient(serviceAccount));
    case Services.OpenRouter:
      return withStoredShapes(OpenRouterClient(serviceAccount));
    case Services.Turso:
      return withStoredShapes(TursoClient(serviceAccount));
    case Services.R2:
      return withStoredShapes(R2Client(serviceAccount));
    case Services.D1:
      return withStoredShapes(D1Client(serviceAccount));
    case Services.OpenSearch:
      return withStoredShapes(OpenSearchClient(serviceAccount));
    case Services.Meilisearch:
      return withStoredShapes(MeilisearchClient(serviceAccount));
    case Services.Turbopuffer:
      return withStoredShapes(TurbopufferClient(serviceAccount));
    case Services.Doppler:
      return withStoredShapes(DopplerClient(serviceAccount));
  }
};
