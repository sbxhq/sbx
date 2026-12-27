import {
  newId,
  newOperationId,
  type OrganizationId,
  type SandboxId,
  ServiceResourceBusy,
  ServiceResourceId,
  ServiceResourceNotFound,
  ServiceResourceStatuses,
} from "@sbx/contract";
import { and, asc, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { Database } from "../../database/Database.ts";
import { type ActingMember, SandboxStore } from "../../sandbox/SandboxStore.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { serviceResources, services } from "../schema.ts";
import { ServiceResourceActions } from "../ServiceResourceOperation.ts";
import { ServiceResourceStore } from "../ServiceResourceStore.ts";

/** A sandbox's service resources, as people see them, deleted or reset when a person asks. */
export class ServiceResource extends Context.Service<ServiceResource>()(
  "@sbx/server/service/api/ServiceResource",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const serviceResourceStore = yield* ServiceResourceStore;
      const outbox = yield* Outbox;
      const sandboxStore = yield* SandboxStore;

      const findResources = (sandboxId: SandboxId) =>
        database
          .select({
            id: serviceResources.id,
            sandboxId: serviceResources.sandboxId,
            name: serviceResources.name,
            serviceId: serviceResources.serviceId,
            serviceName: services.name,
            status: serviceResources.status,
            outputs: serviceResources.outputs,
            error: serviceResources.error,
            createdAt: serviceResources.createdAt,
          })
          .from(serviceResources)
          .innerJoin(services, eq(services.id, serviceResources.serviceId))
          .where(eq(serviceResources.sandboxId, sandboxId))
          .orderBy(asc(serviceResources.name), asc(serviceResources.createdAt))
          .pipe(
            Effect.orDie,
            Effect.map((resources) =>
              resources.map((resource) => ({ ...resource, outputs: resource.outputs ?? {} })),
            ),
          );

      const list = Effect.fn("ServiceResource.list")(function* (
        organizationId: OrganizationId,
        sandboxId: SandboxId,
      ) {
        yield* sandboxStore.findOne(sandboxId, organizationId);
        return yield* findResources(sandboxId);
      });

      const details = Effect.fnUntraced(function* (
        sandboxId: SandboxId,
        serviceResourceId: ServiceResourceId,
      ) {
        const resource = (yield* findResources(sandboxId)).find(
          ({ id }) => id === serviceResourceId,
        );
        if (resource === undefined) {
          return yield* Effect.die("A resource just written is gone.");
        }
        return resource;
      });

      /** The resource, held for this transaction, refused while an operation makes or deletes it. */
      const holdIdle = Effect.fnUntraced(function* (
        organizationId: OrganizationId,
        sandboxId: SandboxId,
        serviceResourceId: ServiceResourceId,
      ) {
        const [resource] = yield* database
          .select()
          .from(serviceResources)
          .where(
            and(
              eq(serviceResources.organizationId, organizationId),
              eq(serviceResources.sandboxId, sandboxId),
              eq(serviceResources.id, serviceResourceId),
            ),
          )
          .for("update")
          .pipe(Effect.orDie);
        if (resource === undefined) {
          return yield* new ServiceResourceNotFound({ message: "There is no such resource." });
        }
        if (resource.status === ServiceResourceStatuses.Deleting) {
          return yield* new ServiceResourceBusy({ message: "sbx is deleting it already." });
        }
        if (resource.status === ServiceResourceStatuses.Creating) {
          return yield* new ServiceResourceBusy({
            message: "sbx is making it. Delete it once it is ready or failed.",
          });
        }
        return resource;
      });

      const markDeleting = Effect.fnUntraced(function* (
        organizationId: OrganizationId,
        serviceResourceId: ServiceResourceId,
      ) {
        const operationId = newOperationId();
        yield* database
          .update(serviceResources)
          .set({ status: ServiceResourceStatuses.Deleting, operationId })
          .where(eq(serviceResources.id, serviceResourceId))
          .pipe(Effect.orDie);
        yield* serviceResourceStore.startOperation(
          { organizationId, serviceResourceId, operationId },
          ServiceResourceActions.Delete,
        );
      });

      const remove = Effect.fn("ServiceResource.remove")(function* (
        organizationId: OrganizationId,
        sandboxId: SandboxId,
        serviceResourceId: ServiceResourceId,
        actingMember: ActingMember,
      ) {
        yield* sandboxStore.findActedOn(sandboxId, organizationId, actingMember);
        yield* Effect.gen(function* () {
          yield* holdIdle(organizationId, sandboxId, serviceResourceId);
          yield* markDeleting(organizationId, serviceResourceId);
        }).pipe(outbox.withTransaction);
        return yield* details(sandboxId, serviceResourceId);
      });

      /**
       * Deletes the resource and makes a new one from the recipe as it is now, in one transaction; the
       * new resource's data starts from the service's again.
       */
      const reset = Effect.fn("ServiceResource.reset")(function* (
        organizationId: OrganizationId,
        sandboxId: SandboxId,
        serviceResourceId: ServiceResourceId,
        actingMember: ActingMember,
      ) {
        yield* sandboxStore.findActedOn(sandboxId, organizationId, actingMember);
        const recipeServices = yield* sandboxStore.readRecipeServices(sandboxId);
        const newServiceResourceId = yield* Schema.decodeEffect(ServiceResourceId)(
          newId("service_resource"),
        ).pipe(Effect.orDie);
        yield* Effect.gen(function* () {
          const resource = yield* holdIdle(organizationId, sandboxId, serviceResourceId);
          if (resource.status === ServiceResourceStatuses.Detached) {
            return yield* new ServiceResourceBusy({
              message: "The recipe no longer names it. Delete it instead.",
            });
          }
          const recipeService = recipeServices.find(({ name }) => name === resource.name);
          if (recipeService?.serviceId !== resource.serviceId) {
            return yield* new ServiceResourceBusy({
              message: `The recipe no longer names it for ${resource.serviceId}. Delete it instead.`,
            });
          }
          yield* markDeleting(organizationId, serviceResourceId);
          const operationId = newOperationId();
          yield* database
            .insert(serviceResources)
            .values({
              id: newServiceResourceId,
              organizationId,
              sandboxId,
              name: resource.name,
              serviceAccountId: resource.serviceAccountId,
              serviceId: resource.serviceId,
              options: recipeService.options,
              status: ServiceResourceStatuses.Creating,
              operationId,
            })
            .pipe(Effect.orDie);
          yield* serviceResourceStore.startOperation(
            { organizationId, serviceResourceId: newServiceResourceId, operationId },
            ServiceResourceActions.Make,
          );
        }).pipe(outbox.withTransaction);
        return yield* details(sandboxId, newServiceResourceId);
      });

      return { list, remove, reset };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(ServiceResourceStore.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Outbox.layer),
  );
}
