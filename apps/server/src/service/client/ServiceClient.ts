import type {
  AccountSettings,
  ServiceId,
  ServiceOptions,
  ServiceOutput,
  ServiceResourceId,
  SettingChoice,
} from "@sbx/contract";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { ServiceError } from "./ServiceError.ts";

/**
 * The ids that address a resource at its service (a project and a branch), recorded when it is
 * made; everything after addresses the resource by them, never by the account's settings.
 */
export const ServiceLocation = Schema.Record(Schema.String, Schema.String);
export type ServiceLocation = typeof ServiceLocation.Type;

/** Where a resource is at its service: `Failed` when the service gave up on it. */
export type ResourceStatusAtService = Data.TaggedEnum<{
  Creating: {};
  Ready: {};
  Gone: {};
  Failed: { readonly message: string };
}>;
export const ResourceStatusAtService = Data.taggedEnum<ResourceStatusAtService>();

/**
 * What sbx asks of every service, with one account's key (and its base URL), its settings and its
 * resources' locations typed as that service defines them. Resources are made asynchronously: `create`
 * starts one, `status` says when it is ready, `credentials` then reads what the app gets. Each
 * client names its resources after the resource id, so `find` finds the resource an earlier `create`
 * started, and `delete` refuses one sbx didn't name.
 */
export type ServiceClient<Id extends ServiceId, Settings, Location extends ServiceLocation> = {
  readonly serviceId: Id;
  /** The account's settings as stored, decoded to the service's own; refused when incomplete. */
  readonly settingsOf: (
    operation: string,
    settings: AccountSettings,
  ) => Effect.Effect<Settings, ServiceError>;
  /** A resource's recorded location, decoded to the service's own. */
  readonly locationOf: (
    operation: string,
    serviceLocation: ServiceLocation,
  ) => Effect.Effect<Location, ServiceError>;
  /** Whether the service accepts the key with these settings, in one call where possible. */
  readonly check: (settings: Settings) => Effect.Effect<void, ServiceError>;
  /** What the key reveals of the settings (the only project there is); never asks a person. */
  readonly detect: Effect.Effect<AccountSettings, ServiceError>;
  /** What a "listed" setting can be, given the settings chosen so far. */
  readonly settingChoices: (
    setting: string,
    settings: AccountSettings,
  ) => Effect.Effect<ReadonlyArray<SettingChoice>, ServiceError>;
  readonly find: (
    settings: Settings,
    serviceResourceId: ServiceResourceId,
  ) => Effect.Effect<Option.Option<Location>, ServiceError>;
  readonly create: (
    settings: Settings,
    serviceResourceId: ServiceResourceId,
    options: ServiceOptions<Id>,
  ) => Effect.Effect<Location, ServiceError>;
  readonly status: (location: Location) => Effect.Effect<ResourceStatusAtService, ServiceError>;
  /** Idempotent; the options the resource was made with choose what the outputs point at. */
  readonly credentials: (
    location: Location,
    options: ServiceOptions<Id>,
  ) => Effect.Effect<Readonly<Record<ServiceOutput<Id>, Redacted.Redacted>>, ServiceError>;
  /** Starts deleting the resource; `status` says when it is gone. A resource already gone succeeds. */
  readonly delete: (location: Location) => Effect.Effect<void, ServiceError>;
};

/** A resource's options as stored: the recipe's `with`, before the service's own decode. */
export type StoredServiceOptions = Schema.JsonObject;

/**
 * A client as the registry hands it out: settings, locations and options as stored, decoded by the
 * service's own client and recipe definition before it sees them; outputs go out by name.
 */
export type AnyServiceClient = {
  readonly serviceId: ServiceId;
  readonly check: (settings: AccountSettings) => Effect.Effect<void, ServiceError>;
  readonly detect: Effect.Effect<AccountSettings, ServiceError>;
  readonly settingChoices: (
    setting: string,
    settings: AccountSettings,
  ) => Effect.Effect<ReadonlyArray<SettingChoice>, ServiceError>;
  readonly find: (
    settings: AccountSettings,
    serviceResourceId: ServiceResourceId,
    options: StoredServiceOptions,
  ) => Effect.Effect<Option.Option<ServiceLocation>, ServiceError>;
  readonly create: (
    settings: AccountSettings,
    serviceResourceId: ServiceResourceId,
    options: StoredServiceOptions,
  ) => Effect.Effect<ServiceLocation, ServiceError>;
  readonly status: (
    serviceLocation: ServiceLocation,
  ) => Effect.Effect<ResourceStatusAtService, ServiceError>;
  readonly credentials: (
    serviceLocation: ServiceLocation,
    options: StoredServiceOptions,
  ) => Effect.Effect<Readonly<Record<string, Redacted.Redacted>>, ServiceError>;
  readonly delete: (serviceLocation: ServiceLocation) => Effect.Effect<void, ServiceError>;
};

/**
 * A create tried again after its answer was lost meets what the first call made, named alike, and
 * fails as a conflict; finding it by that name takes it over instead.
 */
export const takingOverOnFailure =
  <Settings, Location, Options>(
    find: (
      settings: Settings,
      serviceResourceId: ServiceResourceId,
    ) => Effect.Effect<Option.Option<Location>, ServiceError>,
    create: (
      settings: Settings,
      serviceResourceId: ServiceResourceId,
      options: Options,
    ) => Effect.Effect<Location, ServiceError>,
  ) =>
  (settings: Settings, serviceResourceId: ServiceResourceId, options: Options) =>
    create(settings, serviceResourceId, options).pipe(
      Effect.catch((createFailed) =>
        find(settings, serviceResourceId).pipe(
          Effect.flatMap(
            Option.match({ onNone: () => Effect.fail(createFailed), onSome: Effect.succeed }),
          ),
        ),
      ),
    );
