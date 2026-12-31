import {
  type AccountSettings,
  newId,
  newOperationId,
  openSettingsOf,
  OperationId,
  type OrganizationId,
  type SandboxId,
  type ServiceId,
  ServiceRecipes,
  ServiceResourceId,
  ServiceResourceStatuses,
} from "@sbx/contract";
import { and, eq, inArray } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { Database } from "../database/Database.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import type { StoredServiceOptions } from "./client/ServiceClient.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { serviceAccounts, serviceResources, services } from "./schema.ts";
import { ServiceResourceRecord } from "./ServiceResourceRecord.ts";
import {
  type ServiceResourceAction,
  ServiceResourceActions,
  ServiceResourceOperation,
  ServiceResourceOperationJob,
  ServiceResourceTarget,
} from "./ServiceResourceOperation.ts";
import { servicePlan, type WantedService } from "./servicePlan.ts";

export const ResourceOperation = Schema.Struct({
  serviceResourceId: ServiceResourceId,
  operationId: OperationId,
  /** The recipe's name for it, for what a refusal says. */
  name: Schema.String,
});
export type ResourceOperation = typeof ResourceOperation.Type;

/**
 * What recording a sandbox's plan came to, journaled by the sandbox operation: the operations it
 * started to await (none for a resource that is ready), and why a service the recipe names can't
 * be made (no account).
 */
export const RecordedPlan = Schema.Struct({
  await: Schema.Array(ResourceOperation),
  refusals: Schema.Array(Schema.String),
});
export type RecordedPlan = typeof RecordedPlan.Type;

/** A resource's secret outputs, as one secret named after its id. */
export const outputsSecretOf = (
  organizationId: OrganizationId,
  serviceResourceId: ServiceResourceId,
) => [organizationSecretPath(organizationId), SecretName.make(serviceResourceId)] as const;

export const SecretOutputs = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

export const splitOutputs = (
  serviceId: ServiceId,
  outputs: Readonly<Record<string, Redacted.Redacted>>,
) => {
  const definitions: Readonly<Record<string, { readonly secret: boolean }>> =
    ServiceRecipes[serviceId].outputs;
  const plain: Record<string, string> = {};
  const secret: Record<string, string> = {};
  for (const [output, value] of Object.entries(outputs)) {
    if (definitions[output]?.secret === true) {
      secret[output] = Redacted.value(value);
      continue;
    }
    plain[output] = Redacted.value(value);
  }
  return { plain, secret };
};

const decodeServiceResource = Schema.decodeUnknownSync(ServiceResourceRecord);

/** How a resource's operation ended, as its row says: made, or refused with why. */
export const AwaitedResource = Schema.Struct({
  name: Schema.String,
  refusal: Schema.NullOr(Schema.String),
});
export type AwaitedResource = typeof AwaitedResource.Type;

/** How often, and how long, the sandbox operation reads its resources while they are made or deleted. */
const AWAIT_POLLING = Schedule.spaced("2 seconds");
const AWAIT_PATIENCE = "30 minutes";

/** Whether the recipe now names another project or database for it than when it was recorded. */
const isPlacedElsewhere = (
  serviceId: ServiceId,
  accountSettings: AccountSettings,
  recordedStoredServiceOptions: StoredServiceOptions,
  wantedStoredServiceOptions: StoredServiceOptions,
) =>
  Object.entries(openSettingsOf(serviceId)).some(
    ([setting, { option }]) =>
      (recordedStoredServiceOptions[option] ?? accountSettings[setting]) !==
      (wantedStoredServiceOptions[option] ?? accountSettings[setting]),
  );

class StillRunning extends Schema.TaggedError<StillRunning>()("StillRunning", {}) {}

/** How an operation's resource ended; none while the operation still owns its row. */
const outcomeOf = (
  { operationId, name }: ResourceOperation,
  awaitedResource: typeof serviceResources.$inferSelect | undefined,
): Option.Option<AwaitedResource> => {
  if (awaitedResource === undefined) return Option.some({ name, refusal: null });
  if (awaitedResource.operationId === operationId) return Option.none();
  if (awaitedResource.status === ServiceResourceStatuses.Ready) {
    return Option.some({ name, refusal: null });
  }
  if (awaitedResource.status === ServiceResourceStatuses.Failed && awaitedResource.error !== null) {
    return Option.some({ name, refusal: awaitedResource.error });
  }
  return Option.some({ name, refusal: `it is ${awaitedResource.status}` });
};

/**
 * What `${services.<name>.<output>}` can name: every output of every ready resource, by name, the
 * secret ones `Redacted`.
 */
export type ServiceOutputs = Readonly<
  Record<string, Readonly<Record<string, string | Redacted.Redacted>>>
>;

/** The read and write path of service resources that the sandbox operation and the API share. */
export class ServiceResourceStore extends Context.Service<ServiceResourceStore>()(
  "@sbx/server/service/ServiceResourceStore",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const outbox = yield* Outbox;

      // The sandbox waits on the resource rows, so each operation can run independently.
      const startOperation = (
        {
          organizationId,
          operationId,
          serviceResourceId,
        }: Omit<ResourceOperation, "name"> & { readonly organizationId: OrganizationId },
        serviceResourceAction: ServiceResourceAction,
      ) =>
        outbox.enqueue(ServiceResourceOperationJob, {
          queue: `service-resource:${serviceResourceId}`,
          deduplicationKey: operationId,
          organizationId,
          payload: ServiceResourceOperation.make({
            operationId,
            target: ServiceResourceTarget.cases.Resource.make({
              serviceResourceId,
              action: serviceResourceAction,
            }),
          }),
        });

      const resourcesOf = (sandboxId: SandboxId) =>
        database
          .select()
          .from(serviceResources)
          .where(eq(serviceResources.sandboxId, sandboxId))
          .pipe(
            Effect.orDie,
            Effect.map((resources) => resources.map((resource) => decodeServiceResource(resource))),
          );

      /** The operations still making the sandbox's resources, for a start that records no plan. */
      const operationsMaking = Effect.fn("ServiceResourceStore.operationsMaking")(function* (
        sandboxId: SandboxId,
      ) {
        const making: Array<ResourceOperation> = [];
        for (const { id, name, status, operationId } of yield* resourcesOf(sandboxId)) {
          if (status !== ServiceResourceStatuses.Creating || operationId === null) continue;
          making.push({ serviceResourceId: id, operationId, name });
        }
        return making;
      });

      /**
       * Brings the sandbox's resources in line with the recipe, as `servicePlan` says, and starts
       * the operations that make them, in one transaction.
       */
      const recordPlan = Effect.fn("ServiceResourceStore.recordPlan")(function* (
        organizationId: OrganizationId,
        sandboxId: SandboxId,
        wantedServices: ReadonlyArray<WantedService<StoredServiceOptions>>,
      ) {
        const transaction = database;
        return yield* Effect.gen(function* () {
          const recorded = (yield* transaction
            .select({
              resource: serviceResources,
              accountSettings: serviceAccounts.settings,
            })
            .from(serviceResources)
            .innerJoin(serviceAccounts, eq(serviceAccounts.id, serviceResources.serviceAccountId))
            .where(eq(serviceResources.sandboxId, sandboxId))).map(
            ({ resource, accountSettings }) => ({
              ...decodeServiceResource(resource),
              accountSettings,
            }),
          );
          const optionsWantedFor = (resource: (typeof recorded)[number]) =>
            wantedServices.find(
              ({ name, serviceId }) => name === resource.name && serviceId === resource.serviceId,
            )?.options ?? resource.options;
          const plan = servicePlan(
            recorded.map((resource) => ({
              id: resource.id,
              name: resource.name,
              serviceId: resource.serviceId,
              status: resource.status,
              located: resource.location !== null,
              moved:
                resource.outputs === null &&
                isPlacedElsewhere(
                  resource.serviceId,
                  resource.accountSettings,
                  resource.options,
                  optionsWantedFor(resource),
                ),
            })),
            wantedServices,
          );
          const toAwait: Array<ResourceOperation> = [];
          const refusals: Array<string> = [];
          /** Never ready, so the recipe's options as they are now apply. */
          const makeAgain = Effect.fnUntraced(function* (unready: (typeof recorded)[number]) {
            const { id: serviceResourceId, name } = unready;
            const operationId = newOperationId();
            yield* transaction
              .update(serviceResources)
              .set({
                status: ServiceResourceStatuses.Creating,
                options: optionsWantedFor(unready),
                error: null,
                outputs: null,
                operationId,
              })
              .where(eq(serviceResources.id, serviceResourceId));
            yield* startOperation(
              { organizationId, serviceResourceId, operationId },
              ServiceResourceActions.Make,
            );
            toAwait.push({ serviceResourceId, operationId, name });
          });

          for (const id of plan.keep) {
            const kept = recorded.find((resource) => resource.id === id);
            if (kept?.status === ServiceResourceStatuses.Creating && kept.operationId !== null) {
              toAwait.push({
                serviceResourceId: id,
                operationId: kept.operationId,
                name: kept.name,
              });
            }
          }
          for (const id of plan.retry) {
            const retried = recorded.find((resource) => resource.id === id);
            if (retried !== undefined) yield* makeAgain(retried);
          }
          for (const serviceResourceId of plan.replace) {
            const operationId = newOperationId();
            yield* transaction
              .update(serviceResources)
              .set({ status: ServiceResourceStatuses.Deleting, operationId })
              .where(eq(serviceResources.id, serviceResourceId));
            yield* startOperation(
              { organizationId, serviceResourceId, operationId },
              ServiceResourceActions.Delete,
            );
          }
          for (const id of plan.reattach) {
            const reattached = recorded.find((resource) => resource.id === id);
            if (reattached === undefined) continue;
            if (reattached.outputs === null) {
              yield* makeAgain(reattached);
              continue;
            }
            yield* transaction
              .update(serviceResources)
              .set({ status: ServiceResourceStatuses.Ready, error: null })
              .where(eq(serviceResources.id, id));
          }
          if (plan.detach.length > 0) {
            yield* transaction
              .update(serviceResources)
              .set({ status: ServiceResourceStatuses.Detached })
              .where(inArray(serviceResources.id, [...plan.detach]));
          }
          if (plan.forget.length > 0) {
            yield* transaction
              .delete(serviceResources)
              .where(inArray(serviceResources.id, [...plan.forget]));
          }
          for (const wanted of plan.make) {
            const [serviceAccount] = yield* transaction
              .select({ id: serviceAccounts.id, serviceName: services.name })
              .from(serviceAccounts)
              .innerJoin(services, eq(services.id, serviceAccounts.serviceId))
              .where(
                and(
                  eq(serviceAccounts.organizationId, organizationId),
                  eq(serviceAccounts.serviceId, wanted.serviceId),
                ),
              );
            if (serviceAccount === undefined) {
              refusals.push(
                `services.${wanted.name}: the organization has no ${wanted.serviceId} account; add one under Settings → Services.`,
              );
              continue;
            }
            const serviceResourceId = yield* Schema.decodeEffect(ServiceResourceId)(
              newId("service_resource"),
            ).pipe(Effect.orDie);
            const operationId = newOperationId();
            yield* transaction.insert(serviceResources).values({
              id: serviceResourceId,
              organizationId,
              sandboxId,
              name: wanted.name,
              serviceAccountId: serviceAccount.id,
              serviceId: wanted.serviceId,
              options: wanted.options,
              status: ServiceResourceStatuses.Creating,
              operationId,
            });
            yield* startOperation(
              { organizationId, serviceResourceId, operationId },
              ServiceResourceActions.Make,
            );
            toAwait.push({ serviceResourceId, operationId, name: wanted.name });
          }
          return { await: toAwait, refusals };
        }).pipe(outbox.withTransaction, Effect.orDie);
      });

      /**
       * Marks every resource of the sandbox `deleting` under an operation of its own (one already
       * deleting keeps its operation), for the sandbox's delete to start and await.
       */
      const markAllDeleting = Effect.fn("ServiceResourceStore.markAllDeleting")(function* (
        sandboxId: SandboxId,
      ) {
        const transaction = database;
        return yield* Effect.gen(function* () {
          const recorded = (yield* transaction
            .select()
            .from(serviceResources)
            .where(eq(serviceResources.sandboxId, sandboxId))
            .for("update")).map((resource) => decodeServiceResource(resource));
          const deletes: Array<ResourceOperation> = [];
          for (const resource of recorded) {
            if (
              resource.status === ServiceResourceStatuses.Deleting &&
              resource.operationId !== null
            ) {
              deletes.push({
                serviceResourceId: resource.id,
                operationId: resource.operationId,
                name: resource.name,
              });
              continue;
            }
            const operationId = newOperationId();
            yield* transaction
              .update(serviceResources)
              .set({ status: ServiceResourceStatuses.Deleting, operationId })
              .where(eq(serviceResources.id, resource.id));
            yield* startOperation(
              {
                organizationId: resource.organizationId,
                serviceResourceId: resource.id,
                operationId,
              },
              ServiceResourceActions.Delete,
            );
            deletes.push({ serviceResourceId: resource.id, operationId, name: resource.name });
          }
          return deletes;
        }).pipe(outbox.withTransaction, Effect.orDie);
      });

      /**
       * Every output of the sandbox's ready resources, the secret ones from the secret store, and
       * why each attached resource that isn't ready has none, as awaiting it says: a resume doesn't
       * await one already refused, and a reference to it would otherwise only say it has no value.
       * Read when the app's commands need them, never journaled.
       */
      const readOutputs = Effect.fn("ServiceResourceStore.readOutputs")(function* (
        sandboxId: SandboxId,
      ) {
        const outputs: Record<string, Record<string, string | Redacted.Redacted>> = {};
        const refusals: Array<string> = [];
        for (const resource of yield* resourcesOf(sandboxId)) {
          if (resource.status === ServiceResourceStatuses.Failed) {
            refusals.push(`services.${resource.name}: ${resource.error}`);
            continue;
          }
          if (resource.status === ServiceResourceStatuses.Creating) {
            refusals.push(`services.${resource.name}: it is ${resource.status}`);
            continue;
          }
          if (resource.status !== ServiceResourceStatuses.Ready) continue;
          const secret = yield* secretStore
            .get(...outputsSecretOf(resource.organizationId, resource.id))
            .pipe(Effect.orDie);
          let secretOutputs: Readonly<Record<string, Redacted.Redacted>> = {};
          if (Option.isSome(secret)) {
            const decodedOutputs = yield* Schema.decodeEffect(SecretOutputs)(
              Redacted.value(secret.value),
            ).pipe(Effect.orDie);
            secretOutputs = Object.fromEntries(
              Object.entries(decodedOutputs).map(([output, value]) => [
                output,
                Redacted.make(value),
              ]),
            );
          }
          outputs[resource.name] = { ...resource.outputs, ...secretOutputs };
        }
        return { outputs, refusals };
      });

      /**
       * Waits until each operation's resource is no longer its own (made, refused, deleted or taken
       * over), reading the rows: a running operation owns its row (`operation_id`).
       */
      const awaitOperations = Effect.fn("ServiceResourceStore.awaitOperations")(function* (
        resourceOperations: ReadonlyArray<ResourceOperation>,
      ) {
        if (resourceOperations.length === 0) return [];
        const readOutcomes = database
          .select()
          .from(serviceResources)
          .where(
            inArray(
              serviceResources.id,
              resourceOperations.map(({ serviceResourceId }) => serviceResourceId),
            ),
          )
          .pipe(
            Effect.orDie,
            Effect.flatMap((awaitedResources) =>
              Effect.fromOption(
                Option.all(
                  resourceOperations.map((resourceOperation) =>
                    outcomeOf(
                      resourceOperation,
                      awaitedResources.find(({ id }) => id === resourceOperation.serviceResourceId),
                    ),
                  ),
                ),
                () => new StillRunning(),
              ),
            ),
          );
        return yield* readOutcomes.pipe(
          Effect.retry({ schedule: AWAIT_POLLING, while: Schema.is(StillRunning) }),
          Effect.timeoutOrElse({
            duration: AWAIT_PATIENCE,
            orElse: () =>
              Effect.succeed(
                resourceOperations.map(({ name }) => ({
                  name,
                  refusal: "it wasn't done within 30 minutes",
                })),
              ),
          }),
          Effect.orDie,
        );
      });

      return {
        awaitOperations,
        resourcesOf,
        operationsMaking,
        recordPlan,
        markAllDeleting,
        readOutputs,
        startOperation,
      };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(Outbox.layer),
  );
}
