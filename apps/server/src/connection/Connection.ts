import {
  type AccountSettings,
  type AddConnection,
  BaseImageBuilding,
  BaseImageNotBuilt,
  type OrganizationId,
  ConnectionAlreadyAdded,
  ConnectionId,
  ConnectionInUse,
  ConnectionKeyNotChecked,
  ConnectionKeyRejected,
  ConnectionSettingInvalid,
  type DetectConnectionSettings,
  type KeyStatus,
  KeyStatuses,
  NoConnection,
  ConnectionNotFound,
  type ProviderId,
  ProviderNotOffered,
  ProviderNotReached,
  ConnectionUnavailable,
  type ImageStatus,
  ImageStatuses,
  type ListConnectionSettingChoices,
  newId,
} from "@sbx/contract";
import { and, asc, eq, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { DeadLetter } from "../dead-letter/DeadLetter.ts";
import { makeCircuitBreaker, unavailableUntil } from "../external/calls.ts";
import { Database } from "../database/Database.ts";
import { Image } from "../image/Image.ts";
import { images } from "../image/schema.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import {
  invalidSettingOf,
  keyEndingOf,
  keyStatusBeforeSaving,
  keyStatusOf,
  makeKeyedClients,
  saveReplacedKey,
} from "../secret/keys.ts";
import { Template } from "../repository/Template.ts";
import { baseImageBuild } from "../repository/templateBuild.ts";
import { WebhookReceiver } from "../webhook/WebhookReceiver.ts";
import { makeProviderClient, webhookSetupOf } from "./provider/makeProviderClient.ts";
import type { ProviderError } from "./provider/ProviderError.ts";
import { providers, connections, type StoredConnection } from "./schema.ts";

/**
 * One circuit per provider endpoint: the provider's own service is shared by every organization;
 * a self-hosted install gets its own, so one organization's unreachable install stops no one else.
 */
const circuitKeyOf = (providerId: ProviderId, apiUrl: string | null) => {
  if (apiUrl === null) return providerId;
  return `${providerId}:${new URL(apiUrl).href}`;
};

/** A connection's API key is in its organization's folder, named after the connection. */
const keySecretOf = (organizationId: OrganizationId, connectionId: ConnectionId) =>
  [organizationSecretPath(organizationId), SecretName.make(connectionId)] as const;

/**
 * What a call made with a key a person just entered says when the provider refuses it, or one of
 * the settings with it; none for any other failure.
 */
const enteredKeyRefusal = (providerName: string) => (providerError: ProviderError) => {
  if (providerError.failure === "unauthorized") {
    return new ConnectionKeyRejected({
      providerId: providerError.providerId,
      message: `${providerName} refused this key: ${providerError.message}`,
    });
  }
  if (providerError.setting !== undefined && !providerError.retryable) {
    return new ConnectionSettingInvalid({
      providerId: providerError.providerId,
      setting: providerError.setting,
      message: providerError.message,
    });
  }
  return undefined;
};

/** What a call made with a key a person just entered says when the provider can't be asked. */
const asked = (providerName: string) => (providerError: ProviderError) =>
  enteredKeyRefusal(providerName)(providerError) ??
  new ProviderNotReached({
    providerId: providerError.providerId,
    message: `${providerName} didn't answer: ${providerError.message}`,
  });

/** Why no sandbox starts on a connection without a base image: whether waiting for it helps. */
const noBaseImageMessageOf = (connectionDetails: {
  readonly providerName: string;
  readonly baseImageStatus: ImageStatus | null;
}) => {
  if (connectionDetails.baseImageStatus === ImageStatuses.Building) {
    return `sbx is still building its image on ${connectionDetails.providerName}. Try again once it is built.`;
  }
  return `sbx has no image on ${connectionDetails.providerName} to start a sandbox from. Build it under Settings → Providers.`;
};

/** An organization's connections, and the client that talks to each one's provider. */
export class Connection extends Context.Service<Connection>()("@sbx/server/connection/Connection", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const sqlClient = yield* SqlClient.SqlClient;
    const secretStore = yield* SecretStore;
    const image = yield* Image;
    const template = yield* Template;
    const sandboxStore = yield* SandboxStore;
    const deadLetter = yield* DeadLetter;
    const webhookReceiver = yield* WebhookReceiver;
    const httpClient = yield* HttpClient.HttpClient;
    const circuitBreaker = yield* makeCircuitBreaker("Connection provider");

    const clientOf = (
      providerId: ProviderId,
      apiUrl: string | null,
      accountSettings: AccountSettings,
      apiKey: Redacted.Redacted,
      whenUnauthorized: Effect.Effect<void> = Effect.void,
    ) =>
      makeProviderClient(providerId, {
        apiKey,
        apiUrl,
        settings: accountSettings,
        httpClient,
        callGuards: {
          circuitBreaker,
          circuitKey: circuitKeyOf(providerId, apiUrl),
          whenUnauthorized,
        },
      });

    const connectionUnavailableUntil = (connectionDetails: {
      readonly providerId: ProviderId;
      readonly apiUrl: string | null;
    }) =>
      unavailableUntil(
        circuitBreaker,
        circuitKeyOf(connectionDetails.providerId, connectionDetails.apiUrl),
      );

    /** The connections that match, oldest first, each with its provider's name. */
    // Picked, or with none picked in the organization, the first connected.
    const defaultConnection = sql<boolean>`${connections.isDefault} or not exists (select 1 from ${connections} as other where other.organization_id = ${connections.organizationId} and (other.is_default or other.created_at < ${connections.createdAt}))`;

    const findConnections = (condition: SQL | undefined) =>
      database
        .select({
          id: connections.id,
          providerId: connections.providerId,
          providerName: providers.name,
          keyParts: providers.keyParts,
          connectionSettings: providers.connectionSettings,
          settings: connections.settings,
          apiUrl: connections.apiUrl,
          keyStatus: connections.keyStatus,
          keyEnding: connections.keyEnding,
          baseImageStatus: images.status,
          baseImageError: images.error,
          baseImageBuiltAt: images.builtAt,
          baseImageFingerprint: images.builtFingerprint,
          isDefault: defaultConnection,
        })
        .from(connections)
        .innerJoin(providers, eq(providers.id, connections.providerId))
        .leftJoin(images, and(eq(images.connectionId, connections.id), isNull(images.repositoryId)))
        .where(condition)
        .orderBy(asc(connections.createdAt))
        .pipe(
          Effect.orDie,
          Effect.map((foundConnections) =>
            foundConnections.map(({ baseImageFingerprint, ...connectionDetails }) => ({
              ...connectionDetails,
              baseImageBehind:
                connectionDetails.baseImageBuiltAt !== null &&
                baseImageFingerprint !== baseImageBuild.fingerprint,
            })),
          ),
        );

    const get = Effect.fn("Connection.get")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      const [connectionDetails] = yield* findConnections(
        and(eq(connections.organizationId, organizationId), eq(connections.id, connectionId)),
      );
      if (connectionDetails === undefined) {
        return yield* new ConnectionNotFound({ message: "There is no such connection." });
      }
      return {
        ...connectionDetails,
        unavailableUntil: yield* connectionUnavailableUntil(connectionDetails),
      };
    });

    // Every provider call of a sandbox operation needs its connection's client; reusing it saves a
    // database and a secret store read per step.
    const clients = yield* makeKeyedClients({
      load: Effect.fnUntraced(function* (connectionId: ConnectionId) {
        const [storedConnection] = yield* database
          .select()
          .from(connections)
          .where(eq(connections.id, connectionId))
          .pipe(Effect.orDie);
        if (storedConnection === undefined) {
          return yield* new NoConnection({
            providerId: null,
            message: "The connection was removed.",
          });
        }
        return storedConnection;
      }),
      keySecretOf: (storedConnection: StoredConnection) =>
        keySecretOf(storedConnection.organizationId, storedConnection.id),
      missingKey: (storedConnection) =>
        new NoConnection({
          providerId: storedConnection.providerId,
          message: "The connection's key is gone. Replace it under Settings → Providers.",
        }),
      makeClient: (storedConnection, apiKey, whenUnauthorized) =>
        clientOf(
          storedConnection.providerId,
          storedConnection.apiUrl,
          storedConnection.settings,
          apiKey,
          whenUnauthorized,
        ),
      recordRejectedKey: (storedConnection) =>
        database
          .update(connections)
          .set({ keyStatus: KeyStatuses.Rejected })
          .where(eq(connections.id, storedConnection.id))
          .pipe(Effect.orDie),
    });

    const recordKeyStatus = Effect.fn("Connection.recordKeyStatus")(function* (
      connectionId: ConnectionId,
      connectionKeyStatus: KeyStatus,
    ) {
      yield* database
        .update(connections)
        .set({ keyStatus: connectionKeyStatus })
        .where(eq(connections.id, connectionId))
        .pipe(Effect.orDie);
    });

    const offeredProviders = database
      .select({
        id: providers.id,
        name: providers.name,
        selfHostable: providers.selfHostable,
        keyParts: providers.keyParts,
        keyGuideUrl: providers.keyGuideUrl,
        connectionSettings: providers.connectionSettings,
      })
      .from(providers)
      .where(eq(providers.enabled, true))
      .orderBy(asc(providers.name))
      .pipe(
        Effect.map((offered) =>
          offered.map((provider) => ({ ...provider, webhookSetup: webhookSetupOf(provider.id) })),
        ),
        Effect.orDie,
      );

    /** What the connection's latest base image build printed, its last part. */
    const baseImageLog = Effect.fn("Connection.baseImageLog")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      yield* get(organizationId, connectionId);
      return { log: yield* image.logOf(connectionId, null) };
    });

    const list = Effect.fn("Connection.list")(function* (organizationId: OrganizationId) {
      const organizationConnections = yield* findConnections(
        eq(connections.organizationId, organizationId),
      );
      return yield* Effect.forEach(
        organizationConnections,
        Effect.fnUntraced(function* (connectionDetails) {
          return {
            ...connectionDetails,
            unavailableUntil: yield* connectionUnavailableUntil(connectionDetails),
          };
        }),
      );
    });

    const offeredProviderOf = Effect.fnUntraced(function* (providerId: ProviderId) {
      const [offeredProvider] = yield* database
        .select({
          name: providers.name,
          keyParts: providers.keyParts,
          connectionSettings: providers.connectionSettings,
        })
        .from(providers)
        .where(and(eq(providers.id, providerId), eq(providers.enabled, true)))
        .pipe(Effect.orDie);
      if (offeredProvider === undefined) {
        return yield* new ProviderNotOffered({
          providerId,
          message: `This server doesn't offer ${providerId}.`,
        });
      }
      return offeredProvider;
    });

    /** The provider, once the settings are the ones its connections take. */
    const providerWithSettings = Effect.fnUntraced(function* (
      providerId: ProviderId,
      accountSettings: AccountSettings,
    ) {
      const offeredProvider = yield* offeredProviderOf(providerId);
      const invalidSetting = invalidSettingOf(offeredProvider.connectionSettings, accountSettings);
      if (invalidSetting !== undefined) {
        return yield* new ConnectionSettingInvalid({ providerId, ...invalidSetting });
      }
      return offeredProvider;
    });

    /**
     * What a key reveals of the settings a connection needs, never saved; a provider whose
     * connections need none only checks the key.
     */
    const detectSettings = Effect.fn("Connection.detectSettings")(function* (
      providerId: ProviderId,
      detectConnectionSettings: DetectConnectionSettings,
    ) {
      const offeredProvider = yield* offeredProviderOf(providerId);
      const providerClient = clientOf(
        providerId,
        detectConnectionSettings.apiUrl,
        {},
        detectConnectionSettings.key,
      );
      if (providerClient.accountSettings === undefined) {
        yield* providerClient.checkKey.pipe(Effect.mapError(asked(offeredProvider.name)));
        const noSettings: AccountSettings = {};
        return noSettings;
      }
      return yield* providerClient.accountSettings.detect.pipe(
        Effect.mapError(asked(offeredProvider.name)),
      );
    });

    /** A setting's choices: its fixed list, or what the provider lists for a key not yet saved. */
    const settingChoices = Effect.fn("Connection.settingChoices")(function* (
      providerId: ProviderId,
      listConnectionSettingChoices: ListConnectionSettingChoices,
    ) {
      const { setting } = listConnectionSettingChoices;
      const offeredProvider = yield* offeredProviderOf(providerId);
      const definition = offeredProvider.connectionSettings.find(({ name }) => name === setting);
      if (definition === undefined) {
        return yield* new ConnectionSettingInvalid({
          providerId,
          setting,
          message: `${offeredProvider.name} has no setting named ${setting}.`,
        });
      }
      if (definition.choices !== "listed") return definition.fixed ?? [];
      const { accountSettings } = clientOf(
        providerId,
        listConnectionSettingChoices.apiUrl,
        {},
        listConnectionSettingChoices.key,
      );
      if (accountSettings === undefined) {
        return yield* Effect.die(
          new Error(`${offeredProvider.name}'s client lists no choices for ${setting}.`),
        );
      }
      return yield* accountSettings
        .settingChoices(setting, listConnectionSettingChoices.settings)
        .pipe(Effect.mapError(asked(offeredProvider.name)));
    });

    /** Asks the provider whether it takes a key with these settings, without saving it. */
    const testKey = Effect.fn("Connection.testKey")(function* (addConnection: AddConnection) {
      const { providerId, apiUrl, settings, key } = addConnection;
      const offeredProvider = yield* providerWithSettings(providerId, settings);
      yield* clientOf(providerId, apiUrl, settings, key).checkKey.pipe(
        Effect.mapError(asked(offeredProvider.name)),
      );
    });

    const add = Effect.fn("Connection.add")(function* (
      organizationId: OrganizationId,
      addConnection: AddConnection,
    ) {
      const { providerId, apiUrl, settings } = addConnection;
      const offeredProvider = yield* providerWithSettings(providerId, settings);
      const keyStatus = yield* keyStatusBeforeSaving(
        clientOf(providerId, apiUrl, settings, addConnection.key).checkKey,
        enteredKeyRefusal(offeredProvider.name),
      );
      const connectionId = yield* Schema.decodeEffect(ConnectionId)(newId("connection")).pipe(
        Effect.orDie,
      );
      // The row before the key: a connection whose key didn't get saved shows, and its key can be
      // replaced or the connection removed; a saved key without its connection would be invisible.
      const [insertedConnection] = yield* database
        .insert(connections)
        .values({
          id: connectionId,
          organizationId,
          providerId,
          apiUrl,
          settings,
          keyEnding: keyEndingOf(addConnection.key),
        })
        .onConflictDoNothing()
        .returning({ id: connections.id })
        .pipe(Effect.orDie);
      if (insertedConnection === undefined) {
        return yield* new ConnectionAlreadyAdded({
          providerId,
          message: `The organization already has a ${offeredProvider.name} connection.`,
        });
      }
      yield* secretStore
        .create(...keySecretOf(organizationId, connectionId), addConnection.key)
        .pipe(Effect.orDie);
      if (keyStatus !== KeyStatuses.Unchecked) {
        yield* recordKeyStatus(connectionId, keyStatus);
      }
      // A key that works can build the image sandboxes start from.
      if (keyStatus === KeyStatuses.Accepted) {
        yield* image.startBuild(organizationId, connectionId, null);
      }
      return yield* get(organizationId, connectionId).pipe(Effect.orDie);
    });

    const replaceKey = Effect.fn("Connection.replaceKey")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
      apiKey: Redacted.Redacted,
    ) {
      const connectionDetails = yield* get(organizationId, connectionId);
      const keyStatus = yield* keyStatusBeforeSaving(
        clientOf(
          connectionDetails.providerId,
          connectionDetails.apiUrl,
          connectionDetails.settings,
          apiKey,
        ).checkKey,
        enteredKeyRefusal(connectionDetails.providerName),
      );
      yield* saveReplacedKey({
        secretStore,
        keySecret: keySecretOf(organizationId, connectionId),
        apiKey,
        keyStatus,
        recordKeyStatus: (newKeyStatus) => recordKeyStatus(connectionId, newKeyStatus),
        recordSavedKey: (savedKey) =>
          database
            .update(connections)
            .set(savedKey)
            .where(eq(connections.id, connectionId))
            .pipe(Effect.asVoid, Effect.orDie),
        invalidateClient: clients.invalidate(connectionId),
      });
      // A connection that never got its base image (its first key didn't work) builds it now.
      if (keyStatus === KeyStatuses.Accepted && connectionDetails.baseImageBuiltAt === null) {
        yield* image.startBuild(organizationId, connectionId, null);
      }
      // Read again: the check can open the circuit, and the build may have started.
      return yield* get(organizationId, connectionId);
    });

    /** Builds the connection's base image again, unless a build is running. */
    const buildBaseImage = Effect.fn("Connection.buildBaseImage")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      yield* get(organizationId, connectionId);
      const started = yield* image.startBuild(organizationId, connectionId, null);
      if (!started) {
        return yield* new BaseImageBuilding({
          connectionId,
          message: "sbx is building this connection's base image already.",
        });
      }
      return yield* get(organizationId, connectionId);
    });

    /**
     * Rebuilds every built base image whose steps are older than this code's, on a key that works.
     * One whose last build failed waits for a person, who sees why.
     */
    const rebuildBehindBaseImages = Effect.fn("Connection.rebuildBehindBaseImages")(function* () {
      const behindConnections = yield* database
        .select({ organizationId: connections.organizationId, connectionId: connections.id })
        .from(connections)
        .innerJoin(
          images,
          and(eq(images.connectionId, connections.id), isNull(images.repositoryId)),
        )
        .where(
          and(
            eq(connections.keyStatus, KeyStatuses.Accepted),
            eq(images.status, ImageStatuses.Built),
            or(
              isNull(images.builtFingerprint),
              ne(images.builtFingerprint, baseImageBuild.fingerprint),
            ),
          ),
        )
        .pipe(Effect.orDie);
      yield* Effect.forEach(
        behindConnections,
        Effect.fnUntraced(function* ({ organizationId, connectionId }) {
          // False when a build started meanwhile, which builds these steps too.
          const started = yield* image.startBuild(organizationId, connectionId, null);
          if (started) {
            yield* Effect.logInfo("Rebuilding a base image built from older steps", {
              connectionId,
            });
          }
        }),
        { concurrency: 4, discard: true },
      );
    });

    const checkKey = Effect.fn("Connection.checkKey")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      const connectionDetails = yield* get(organizationId, connectionId);
      const keyStatus = yield* clients.get(connectionId).pipe(
        Effect.flatMap((providerClient) => keyStatusOf(providerClient.checkKey)),
        Effect.mapError(({ message }) => new ConnectionKeyNotChecked({ connectionId, message })),
      );
      yield* recordKeyStatus(connectionId, keyStatus);
      // A key saved unchecked, as the provider didn't answer, started no build.
      if (keyStatus === KeyStatuses.Accepted && connectionDetails.baseImageStatus === null) {
        yield* image.startBuild(organizationId, connectionId, null);
      }
      return yield* get(organizationId, connectionId);
    });

    const remove = Effect.fn("Connection.remove")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      yield* get(organizationId, connectionId);
      // Taken before the key goes, so the image can still be deleted once the connection is.
      const providerClient = yield* clients.get(connectionId).pipe(Effect.option);
      // One transaction holding the connection's row (`for update`): adding a sandbox, a dead letter
      // or a webhook takes a key-share lock on it through its foreign key, so none can be added
      // between these checks and the delete.
      // The images are read under the locks a build takes to record one, so they are the last.
      const removedReferences = yield* database
        .transaction(
          Effect.fnUntraced(function* (transaction) {
            yield* transaction
              .select({ id: connections.id })
              .from(connections)
              .where(eq(connections.id, connectionId))
              .for("update");
            const uses = [
              {
                inUse: sandboxStore.connectionHasSandboxes(connectionId),
                message: "Delete the sandboxes on this connection first.",
              },
              {
                inUse: deadLetter.connectionHasDeadLetters(connectionId),
                message: "This connection has dead letters. Retry or dismiss them first.",
              },
              {
                inUse: webhookReceiver.connectionHasWebhook(connectionId),
                message: "Remove this connection's webhook first.",
              },
            ];
            for (const use of uses) {
              if (yield* use.inUse) {
                return yield* new ConnectionInUse({ connectionId, message: use.message });
              }
            }
            // Its images go with it (their rows cascade): its base image and its repositories'
            // templates. Its repositories first, as `Repository.remove` locks a repository before
            // its images, so the two can't wait on each other.
            yield* template.lockRepositoriesOn(connectionId);
            const lockedImages = yield* image.lockImagesOn(connectionId);
            // The key once every lock is held, and before the row, for the same reason `add`
            // saves the row first.
            yield* secretStore
              .delete(...keySecretOf(organizationId, connectionId))
              .pipe(Effect.orDie);
            yield* transaction.delete(connections).where(eq(connections.id, connectionId));
            return lockedImages.flatMap(({ reference }) =>
              Option.toArray(Option.fromNullishOr(reference)),
            );
          }),
        )
        .pipe(Effect.catchTag(["EffectDrizzleQueryError", "SqlError"], Effect.die));
      yield* clients.invalidate(connectionId);
      // Nothing of this connection starts from its images now. A provider can answer two
      // connections the same image (one that reuses identical images), so one still recorded
      // stays. One the provider keeps can be deleted there by hand.
      if (Option.isSome(providerClient)) {
        yield* Effect.forEach(
          removedReferences,
          (reference) => image.deleteImageUnlessRecorded(providerClient.value, reference),
          { discard: true },
        );
      }
    });

    const hasConnection = Effect.fn("Connection.hasConnection")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      const [organizationConnection] = yield* database
        .select({ id: connections.id })
        .from(connections)
        .where(
          and(eq(connections.id, connectionId), eq(connections.organizationId, organizationId)),
        )
        .pipe(Effect.orDie);
      return organizationConnection !== undefined;
    });

    const allConnections = Effect.fn("Connection.allConnections")(function* () {
      return yield* database
        .select({ id: connections.id, organizationId: connections.organizationId })
        .from(connections)
        .pipe(Effect.orDie);
    });

    /** The connection a new sandbox runs on, refused while none can start there. */
    const connectionForNewSandbox = Effect.fn("Connection.connectionForNewSandbox")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      const [connectionDetails] = yield* findConnections(
        and(eq(connections.organizationId, organizationId), eq(connections.id, connectionId)),
      );
      if (connectionDetails !== undefined) {
        const retryAt = yield* connectionUnavailableUntil(connectionDetails);
        // Refused at once instead of queueing an operation that can only fail.
        if (retryAt !== null) {
          return yield* new ConnectionUnavailable({
            connectionId: connectionDetails.id,
            message: `${connectionDetails.providerName} is unavailable right now. sbx tries it again at ${retryAt.toISOString()}.`,
          });
        }
        // A sandbox starts from the connection's base image, so none starts before it is built.
        if (connectionDetails.baseImageBuiltAt === null) {
          return yield* new BaseImageNotBuilt({
            connectionId: connectionDetails.id,
            message: noBaseImageMessageOf(connectionDetails),
          });
        }
        return connectionDetails;
      }
      return yield* new NoConnection({
        providerId: null,
        message: "The organization has no such connection.",
      });
    });

    const setDefault = Effect.fn("Connection.setDefault")(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      yield* get(organizationId, connectionId);
      yield* Effect.gen(function* () {
        yield* database
          .update(connections)
          .set({ isDefault: false })
          .where(
            and(eq(connections.organizationId, organizationId), eq(connections.isDefault, true)),
          );
        yield* database
          .update(connections)
          .set({ isDefault: true })
          .where(
            and(eq(connections.organizationId, organizationId), eq(connections.id, connectionId)),
          );
      }).pipe(sqlClient.withTransaction, Effect.orDie);
      return yield* get(organizationId, connectionId);
    });

    /** The default connection, for a sandbox without a repository; refused as `connectionForNewSandbox` is. */
    const defaultConnectionForNewSandbox = Effect.fn("Connection.defaultConnectionForNewSandbox")(
      function* (organizationId: OrganizationId) {
        const [organizationDefault] = yield* findConnections(
          and(eq(connections.organizationId, organizationId), defaultConnection),
        );
        if (organizationDefault === undefined) {
          return yield* new NoConnection({
            providerId: null,
            message: "Connect a provider first.",
          });
        }
        return yield* connectionForNewSandbox(organizationId, organizationDefault.id);
      },
    );

    return {
      offeredProviders,
      list,
      get,
      add,
      detectSettings,
      settingChoices,
      testKey,
      replaceKey,
      checkKey,
      buildBaseImage,
      rebuildBehindBaseImages,
      baseImageLog,
      remove,
      hasConnection,
      allConnections,
      connectionForNewSandbox,
      setDefault,
      defaultConnectionForNewSandbox,
      clientFor: (connectionId: ConnectionId) => clients.get(connectionId),
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    // In memory while there is one runner; several runners need `layerStoreRedis`. Not Postgres:
    // every provider call reads it.
    Layer.provide(CircuitBreaker.layerStoreMemory()),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Image.layer),
    Layer.provide(Template.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(DeadLetter.layer),
    Layer.provide(WebhookReceiver.layer),
  );
}
