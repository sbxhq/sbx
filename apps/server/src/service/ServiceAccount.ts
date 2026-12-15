import {
  type AddServiceAccount,
  KeyStatuses,
  type KeyStatus,
  newId,
  type OrganizationId,
  ServiceAccountAlreadyAdded,
  ServiceAccountId,
  ServiceAccountInUse,
  ServiceAccountKeyRejected,
  ServiceAccountNotFound,
  type ServiceAccountSettingDefinition,
  ServiceAccountSettingInvalid,
  type ServiceAccountSettings,
  type ServiceId,
  ServiceNotOffered,
  ServiceNotReached,
  ProviderApiUrl,
} from "@sbx/contract";
import { and, asc, eq, type SQL } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Database } from "../database/Database.ts";
import { DeadLetter } from "../dead-letter/DeadLetter.ts";
import { makeCircuitBreaker, unavailableUntil } from "../external/calls.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import {
  keyStatusBeforeSaving,
  keyStatusOf,
  makeKeyedClients,
  saveReplacedKey,
} from "../secret/keys.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { makeServiceClient } from "./client/makeServiceClient.ts";
import type { ServiceError } from "./client/ServiceError.ts";
import {
  serviceAccounts,
  serviceResources,
  services,
  type StoredServiceAccount,
} from "./schema.ts";

/** A service account's API key is in its organization's folder, named after the account. */
const keySecretOf = (organizationId: OrganizationId, serviceAccountId: ServiceAccountId) =>
  [organizationSecretPath(organizationId), SecretName.make(serviceAccountId)] as const;

/** One circuit per service endpoint: an account's own base URL gets its own. */
const circuitKeyOf = (serviceId: ServiceId, baseUrl: string | null) => {
  if (baseUrl === null) return serviceId;
  return `${serviceId}:${new URL(baseUrl).href}`;
};

const invalidSettingOf = (
  accountSettings: ReadonlyArray<ServiceAccountSettingDefinition>,
  serviceAccountSettings: ServiceAccountSettings,
) => {
  for (const name of Object.keys(serviceAccountSettings)) {
    if (!accountSettings.some((definition) => definition.name === name)) {
      return { setting: name, message: `The service has no setting named ${name}.` };
    }
  }
  for (const definition of accountSettings) {
    const value = serviceAccountSettings[definition.name];
    if (value === undefined || value.trim() === "") {
      return { setting: definition.name, message: `Choose the ${definition.label.toLowerCase()}.` };
    }
    if (definition.choices !== "fixed") continue;
    if ((definition.fixed ?? []).some((choice) => choice.value === value)) continue;
    if (definition.otherUrl !== true) {
      return { setting: definition.name, message: "Choose one of the listed values." };
    }
    // sbx sends the key there, so only a public https address, as for a self-hosted provider.
    if (!Schema.is(ProviderApiUrl)(value)) {
      return {
        setting: definition.name,
        message: "Choose a listed one, or enter a public https:// address.",
      };
    }
  }
  return undefined;
};

/** What a call made with a key a person just entered says when it fails. */
const enteredKeyRefusal = (serviceName: string) => (serviceError: ServiceError) => {
  if (serviceError.failure === "unauthorized") {
    return new ServiceAccountKeyRejected({
      serviceId: serviceError.serviceId,
      message: `${serviceName} refused this key: ${serviceError.message}`,
    });
  }
  if (serviceError.setting !== undefined && !serviceError.retryable) {
    return new ServiceAccountSettingInvalid({
      serviceId: serviceError.serviceId,
      setting: serviceError.setting,
      message: serviceError.message,
    });
  }
  return undefined;
};

/** What a call made with a key a person just entered says when the service can't be asked. */
const asked = (serviceName: string) => (serviceError: ServiceError) =>
  enteredKeyRefusal(serviceName)(serviceError) ??
  new ServiceNotReached({
    serviceId: serviceError.serviceId,
    message: `${serviceName} couldn't be asked: ${serviceError.message}`,
  });

export class ServiceAccount extends Context.Service<ServiceAccount>()(
  "@sbx/server/service/ServiceAccount",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const deadLetter = yield* DeadLetter;
      const httpClient = yield* HttpClient.HttpClient;
      const circuitBreaker = yield* makeCircuitBreaker("Service");

      const clientOf = (
        serviceId: ServiceId,
        baseUrl: string | null,
        apiKey: Redacted.Redacted,
        whenUnauthorized: Effect.Effect<void> = Effect.void,
      ) =>
        makeServiceClient(serviceId, {
          apiKey,
          baseUrl,
          httpClient,
          callGuards: {
            circuitBreaker,
            circuitKey: circuitKeyOf(serviceId, baseUrl),
            whenUnauthorized,
          },
        });

      const offeredService = Effect.fnUntraced(function* (serviceId: ServiceId) {
        const [service] = yield* database
          .select()
          .from(services)
          .where(and(eq(services.id, serviceId), eq(services.enabled, true)))
          .pipe(Effect.orDie);
        if (service === undefined) {
          return yield* new ServiceNotOffered({
            serviceId,
            message: `This server doesn't offer ${serviceId}.`,
          });
        }
        return service;
      });

      const findAccounts = (condition: SQL | undefined) =>
        database
          .select({
            id: serviceAccounts.id,
            serviceId: serviceAccounts.serviceId,
            serviceName: services.name,
            keyParts: services.keyParts,
            accountSettings: services.accountSettings,
            settings: serviceAccounts.settings,
            baseUrl: serviceAccounts.baseUrl,
            keyStatus: serviceAccounts.keyStatus,
          })
          .from(serviceAccounts)
          .innerJoin(services, eq(services.id, serviceAccounts.serviceId))
          .where(condition)
          .orderBy(asc(services.name))
          .pipe(Effect.orDie);

      type FoundAccount = Effect.Success<ReturnType<typeof findAccounts>>[number];

      /** Why the account can't be removed now: resources at its service still recorded, or parked. */
      const inUseOf = Effect.fnUntraced(function* (serviceAccountId: ServiceAccountId) {
        const [resource] = yield* database
          .select({ id: serviceResources.id })
          .from(serviceResources)
          .where(eq(serviceResources.serviceAccountId, serviceAccountId))
          .limit(1);
        if (resource !== undefined) {
          return "Sandboxes have resources at this service; delete them, or their sandboxes, first.";
        }
        if (yield* deadLetter.serviceAccountHasDeadLetters(serviceAccountId)) {
          return "Resources at this service are parked as dead letters; retry or dismiss them first.";
        }
        return null;
      }, Effect.orDie);

      const detailsOf = Effect.fnUntraced(function* (foundAccount: FoundAccount) {
        return {
          ...foundAccount,
          unavailableUntil: yield* unavailableUntil(
            circuitBreaker,
            circuitKeyOf(foundAccount.serviceId, foundAccount.baseUrl),
          ),
          inUse: yield* inUseOf(foundAccount.id),
        };
      });

      const get = Effect.fn("ServiceAccount.get")(function* (
        organizationId: OrganizationId,
        serviceAccountId: ServiceAccountId,
      ) {
        const [foundAccount] = yield* findAccounts(
          and(
            eq(serviceAccounts.organizationId, organizationId),
            eq(serviceAccounts.id, serviceAccountId),
          ),
        );
        if (foundAccount === undefined) {
          return yield* new ServiceAccountNotFound({
            message: "There is no such service account.",
          });
        }
        return yield* detailsOf(foundAccount);
      });

      const recordKeyStatus = (serviceAccountId: ServiceAccountId, keyStatus: KeyStatus) =>
        database
          .update(serviceAccounts)
          .set({ keyStatus })
          .where(eq(serviceAccounts.id, serviceAccountId))
          .pipe(Effect.asVoid, Effect.orDie);

      const clients = yield* makeKeyedClients({
        load: Effect.fnUntraced(function* (serviceAccountId: ServiceAccountId) {
          const [storedServiceAccount] = yield* database
            .select()
            .from(serviceAccounts)
            .where(eq(serviceAccounts.id, serviceAccountId))
            .pipe(Effect.orDie);
          if (storedServiceAccount === undefined) {
            return yield* new ServiceAccountNotFound({
              message: "The service account was removed.",
            });
          }
          return storedServiceAccount;
        }),
        keySecretOf: (storedServiceAccount: StoredServiceAccount) =>
          keySecretOf(storedServiceAccount.organizationId, storedServiceAccount.id),
        missingKey: () =>
          new ServiceAccountNotFound({
            message: "The service account's key is gone; replace it under Settings → Services.",
          }),
        makeClient: (storedServiceAccount, apiKey, whenUnauthorized) =>
          clientOf(
            storedServiceAccount.serviceId,
            storedServiceAccount.baseUrl,
            apiKey,
            whenUnauthorized,
          ),
        recordRejectedKey: (storedServiceAccount) =>
          recordKeyStatus(storedServiceAccount.id, KeyStatuses.Rejected),
      });

      const offeredServices = database
        .select({
          id: services.id,
          name: services.name,
          keyParts: services.keyParts,
          keyGuideUrl: services.keyGuideUrl,
          accountSettings: services.accountSettings,
        })
        .from(services)
        .where(eq(services.enabled, true))
        .orderBy(asc(services.name))
        .pipe(Effect.orDie);

      const detectSettings = Effect.fn("ServiceAccount.detectSettings")(function* (
        serviceId: ServiceId,
        apiKey: Redacted.Redacted,
      ) {
        const service = yield* offeredService(serviceId);
        return yield* clientOf(serviceId, null, apiKey).detect.pipe(
          Effect.mapError(asked(service.name)),
        );
      });

      const settingChoices = Effect.fn("ServiceAccount.settingChoices")(function* (
        serviceId: ServiceId,
        apiKey: Redacted.Redacted,
        setting: string,
        serviceAccountSettings: ServiceAccountSettings,
      ) {
        const service = yield* offeredService(serviceId);
        const definition = service.accountSettings.find(({ name }) => name === setting);
        if (definition === undefined) {
          return yield* new ServiceAccountSettingInvalid({
            serviceId,
            setting,
            message: `${service.name} has no setting named ${setting}.`,
          });
        }
        if (definition.choices === "fixed") return definition.fixed ?? [];
        return yield* clientOf(serviceId, null, apiKey)
          .settingChoices(setting, serviceAccountSettings)
          .pipe(Effect.mapError(asked(service.name)));
      });

      const list = Effect.fn("ServiceAccount.list")(function* (organizationId: OrganizationId) {
        const foundAccounts = yield* findAccounts(
          eq(serviceAccounts.organizationId, organizationId),
        );
        return yield* Effect.forEach(foundAccounts, detailsOf);
      });

      const add = Effect.fn("ServiceAccount.add")(function* (
        organizationId: OrganizationId,
        addServiceAccount: AddServiceAccount,
      ) {
        const { serviceId, settings } = addServiceAccount;
        const service = yield* offeredService(serviceId);
        const invalidSetting = invalidSettingOf(service.accountSettings, settings);
        if (invalidSetting !== undefined) {
          return yield* new ServiceAccountSettingInvalid({ serviceId, ...invalidSetting });
        }
        const keyStatus = yield* keyStatusBeforeSaving(
          clientOf(serviceId, null, addServiceAccount.key).check(settings),
          enteredKeyRefusal(service.name),
        );
        const serviceAccountId = yield* Schema.decodeEffect(ServiceAccountId)(
          newId("service_account"),
        ).pipe(Effect.orDie);
        // The row before the key: an account whose key didn't get saved shows, and its key can be
        // replaced or the account removed; a saved key without its account would be invisible.
        const [insertedAccount] = yield* database
          .insert(serviceAccounts)
          .values({ id: serviceAccountId, organizationId, serviceId, settings })
          .onConflictDoNothing()
          .returning({ id: serviceAccounts.id })
          .pipe(Effect.orDie);
        if (insertedAccount === undefined) {
          return yield* new ServiceAccountAlreadyAdded({
            serviceId,
            message: `The organization already has a ${service.name} account.`,
          });
        }
        yield* secretStore
          .create(...keySecretOf(organizationId, serviceAccountId), addServiceAccount.key)
          .pipe(Effect.orDie);
        if (keyStatus !== KeyStatuses.Unchecked) {
          yield* recordKeyStatus(serviceAccountId, keyStatus);
        }
        return yield* get(organizationId, serviceAccountId).pipe(Effect.orDie);
      });

      const replaceKey = Effect.fn("ServiceAccount.replaceKey")(function* (
        organizationId: OrganizationId,
        serviceAccountId: ServiceAccountId,
        apiKey: Redacted.Redacted,
      ) {
        const serviceAccountDetails = yield* get(organizationId, serviceAccountId);
        const keyStatus = yield* keyStatusBeforeSaving(
          clientOf(serviceAccountDetails.serviceId, serviceAccountDetails.baseUrl, apiKey).check(
            serviceAccountDetails.settings,
          ),
          enteredKeyRefusal(serviceAccountDetails.serviceName),
        );
        yield* saveReplacedKey({
          secretStore,
          keySecret: keySecretOf(organizationId, serviceAccountId),
          apiKey,
          keyStatus,
          recordKeyStatus: (newKeyStatus) => recordKeyStatus(serviceAccountId, newKeyStatus),
          invalidateClient: clients.invalidate(serviceAccountId),
        });
        return yield* get(organizationId, serviceAccountId);
      });

      const check = Effect.fn("ServiceAccount.check")(function* (
        organizationId: OrganizationId,
        serviceAccountId: ServiceAccountId,
      ) {
        const serviceAccountDetails = yield* get(organizationId, serviceAccountId);
        const keyStatus = yield* clients.get(serviceAccountId).pipe(
          Effect.flatMap((serviceClient) =>
            keyStatusOf(serviceClient.check(serviceAccountDetails.settings)),
          ),
          Effect.mapError((error) => {
            if (error._tag === "ServiceAccountNotFound") return error;
            return asked(serviceAccountDetails.serviceName)(error);
          }),
        );
        yield* recordKeyStatus(serviceAccountId, keyStatus);
        return yield* get(organizationId, serviceAccountId);
      });

      const remove = Effect.fn("ServiceAccount.remove")(function* (
        organizationId: OrganizationId,
        serviceAccountId: ServiceAccountId,
      ) {
        yield* get(organizationId, serviceAccountId);
        // The resources' foreign key refuses the delete of an account still in use, after this.
        const inUse = yield* inUseOf(serviceAccountId);
        if (inUse !== null) {
          return yield* new ServiceAccountInUse({ serviceAccountId, message: inUse });
        }
        // The key before the row, for the same reason `add` saves the row first.
        yield* secretStore
          .delete(...keySecretOf(organizationId, serviceAccountId))
          .pipe(Effect.orDie);
        yield* database
          .delete(serviceAccounts)
          .where(eq(serviceAccounts.id, serviceAccountId))
          .pipe(Effect.orDie);
        yield* clients.invalidate(serviceAccountId);
      });

      return {
        offeredServices,
        detectSettings,
        settingChoices,
        list,
        get,
        add,
        replaceKey,
        check,
        remove,
        clientFor: (serviceAccountId: ServiceAccountId) => clients.get(serviceAccountId),
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    // In memory while there is one runner, as the providers' circuits are.
    Layer.provide(CircuitBreaker.layerStoreMemory()),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(DeadLetter.layer),
  );
}
