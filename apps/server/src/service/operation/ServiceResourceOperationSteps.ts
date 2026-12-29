import {
  DeadLetterActions,
  type DeadLetterId,
  type OperationId,
  type ServiceResourceId,
  ServiceResourceStatuses,
} from "@sbx/contract";
import { and, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { Database } from "../../database/Database.ts";
import { DeadLetter } from "../../dead-letter/DeadLetter.ts";
import { SecretStore } from "../../secret/SecretStore.ts";
import { asServiceStep, asStep } from "../../workflow/steps.ts";
import { ResourceStatusAtService, ServiceLocation } from "../client/ServiceClient.ts";
import { ServiceError } from "../client/ServiceError.ts";
import { serviceAccounts, serviceResources } from "../schema.ts";
import { ServiceAccount } from "../ServiceAccount.ts";
import { ResourceAccount, TargetResource } from "../ServiceResourceOperation.ts";
import { outputsSecretOf, SecretOutputs, splitOutputs } from "../ServiceResourceStore.ts";

/** While a resource is still being made or deleted: every 2 seconds, for up to 10 minutes. */
const RESOURCE_POLLING = Schedule.spaced("2 seconds").pipe(
  Schedule.upTo({ duration: "10 minutes" }),
);

/**
 * Deleting a resource rides out an outage: a retryable failure is tried again after 5 seconds,
 * doubling, for up to 10 minutes. If it still fails, or the service refuses outright, the delete
 * becomes a dead letter with the resource's location.
 */
const RETRY_FOR_TEN_MINUTES = Schedule.exponential("5 seconds").pipe(
  Schedule.upTo({ duration: "10 minutes" }),
  Schedule.setInputType<ServiceError>(),
  Schedule.while(({ input }) => input.retryable),
);

/** Polling handles waiting; a wait step isn't retried on top of it. */
const NO_RETRY = Schedule.recurs(0);

/** The resource isn't there yet (or not gone yet); read again. */
class StillChanging extends Schema.TaggedError<StillChanging>()("StillChanging", {}) {}

/** A parked resource's dead letter, with how often its delete was tried. */
const ParkedResource = Schema.Struct({ ...ResourceAccount.fields, attempts: Schema.Int });

const owned = (serviceResourceId: ServiceResourceId, operationId: OperationId) =>
  and(eq(serviceResources.id, serviceResourceId), eq(serviceResources.operationId, operationId));

/** Only the operation that still owns the resource may record its outcome. */
export class ServiceResourceOperationSteps extends Context.Service<ServiceResourceOperationSteps>()(
  "@sbx/server/service/operation/ServiceResourceOperationSteps",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const serviceAccount = yield* ServiceAccount;
      const deadLetter = yield* DeadLetter;

      /** The resource and its account's settings while `operationId` owns it; none after. */
      const readResourceOperation = Effect.fnUntraced(
        function* (serviceResourceId: ServiceResourceId, operationId: OperationId) {
          const [resource] = yield* database
            .select({
              id: serviceResources.id,
              organizationId: serviceResources.organizationId,
              sandboxId: serviceResources.sandboxId,
              name: serviceResources.name,
              serviceAccountId: serviceResources.serviceAccountId,
              serviceId: serviceResources.serviceId,
              options: serviceResources.options,
              location: serviceResources.location,
              settings: serviceAccounts.settings,
            })
            .from(serviceResources)
            .innerJoin(serviceAccounts, eq(serviceAccounts.id, serviceResources.serviceAccountId))
            .where(owned(serviceResourceId, operationId))
            .pipe(Effect.orDie);
          return Option.fromNullishOr(resource);
        },
        asStep("ReadResourceOperation", Schema.Option(TargetResource)),
      );

      const parkedResourceStepsFor = (deadLetterId: DeadLetterId) => {
        /** The parked resource while its dead letter is there; none once it was dismissed. */
        const readParkedResource = () =>
          deadLetter
            .readParkedResource(deadLetterId)
            .pipe(asStep("ReadParkedResource", Schema.Option(ParkedResource)));

        const recordRetry = (attempts: number, failure: Option.Option<string>) =>
          deadLetter
            .recordAttempt(deadLetterId, attempts, failure)
            .pipe(asStep("RecordRetry", Schema.Void));

        return { readParkedResource, recordRetry };
      };

      const clientFor = (resourceAccount: ResourceAccount) =>
        serviceAccount
          .clientFor(resourceAccount.serviceAccountId)
          .pipe(
            Effect.mapError(({ message }) =>
              ServiceError.refused(resourceAccount.serviceId, "ServiceAccount", message),
            ),
          );

      /** Deleting a resource by its location, whether its row is still there or was parked. */
      const deleteStepsFor = (resourceAccount: ResourceAccount) => {
        /** Starts deleting the resource; one already gone succeeds. */
        const startDelete = (serviceLocation: ServiceLocation) =>
          clientFor(resourceAccount).pipe(
            Effect.flatMap((client) => client.delete(serviceLocation)),
            asServiceStep("StartDelete", Schema.Void, RETRY_FOR_TEN_MINUTES),
          );

        const waitUntilGone = (serviceLocation: ServiceLocation) =>
          clientFor(resourceAccount).pipe(
            Effect.flatMap((client) => client.status(serviceLocation)),
            Effect.flatMap((resourceStatus): Effect.Effect<void, StillChanging> => {
              if (ResourceStatusAtService.$is("Gone")(resourceStatus)) return Effect.void;
              return Effect.fail(new StillChanging());
            }),
            Effect.retry({ schedule: RESOURCE_POLLING, while: Schema.is(StillChanging) }),
            Effect.catchTag("StillChanging", () =>
              Effect.fail(
                new ServiceError({
                  serviceId: resourceAccount.serviceId,
                  operation: "status",
                  failure: "timeout",
                  retryable: true,
                  message: "The resource wasn't gone within 10 minutes.",
                }),
              ),
            ),
            asServiceStep("WaitUntilGone", Schema.Void, RETRY_FOR_TEN_MINUTES),
          );

        return { startDelete, waitUntilGone };
      };

      const stepsFor = (targetResource: TargetResource, operationId: OperationId) => {
        const serviceClient = () => clientFor(targetResource);

        /** The resource an earlier create already started, named after its id. */
        const findResource = () =>
          serviceClient().pipe(
            Effect.flatMap((client) =>
              client.find(targetResource.settings, targetResource.id, targetResource.options),
            ),
            asServiceStep("FindResource", Schema.Option(ServiceLocation)),
          );

        const createResource = () =>
          serviceClient().pipe(
            Effect.flatMap((client) =>
              client.create(targetResource.settings, targetResource.id, targetResource.options),
            ),
            asServiceStep("CreateResource", ServiceLocation),
          );

        /** Recorded at once, so a delete later addresses the resource by it. */
        const recordLocation = (serviceLocation: ServiceLocation) =>
          database
            .update(serviceResources)
            .set({ location: serviceLocation })
            .where(owned(targetResource.id, operationId))
            .pipe(Effect.asVoid, Effect.orDie, asStep("RecordLocation", Schema.Void));

        /** Reads the resource's status until it is ready; a failed or vanished resource is a refusal. */
        const waitUntilReady = (serviceLocation: ServiceLocation) =>
          serviceClient().pipe(
            Effect.flatMap((client) => client.status(serviceLocation)),
            Effect.flatMap(
              ResourceStatusAtService.$match({
                Ready: (): Effect.Effect<void, ServiceError | StillChanging> => Effect.void,
                Creating: () => Effect.fail(new StillChanging()),
                Gone: () =>
                  Effect.fail(
                    ServiceError.refused(
                      targetResource.serviceId,
                      "status",
                      "The resource disappeared at the service.",
                    ),
                  ),
                Failed: ({ message }) =>
                  Effect.fail(ServiceError.refused(targetResource.serviceId, "status", message)),
              }),
            ),
            Effect.retry({ schedule: RESOURCE_POLLING, while: Schema.is(StillChanging) }),
            Effect.catchTag("StillChanging", () =>
              Effect.fail(
                new ServiceError({
                  serviceId: targetResource.serviceId,
                  operation: "status",
                  failure: "timeout",
                  retryable: false,
                  message: "The resource wasn't ready within 10 minutes.",
                }),
              ),
            ),
            asServiceStep("WaitUntilReady", Schema.Void, NO_RETRY),
          );

        /**
         * Reads the resource's credentials and writes the secret ones to the secret store before the
         * step ends; only the others are returned, and journaled.
         */
        const issueCredentials = Effect.fnUntraced(
          function* (serviceLocation: ServiceLocation) {
            const client = yield* serviceClient();
            const outputs = yield* client.credentials(serviceLocation, targetResource.options);
            const { plain, secret } = splitOutputs(targetResource.serviceId, outputs);
            const encodedSecret = yield* Schema.encodeEffect(SecretOutputs)(secret).pipe(
              Effect.orDie,
            );
            yield* secretStore
              .put(
                ...outputsSecretOf(targetResource.organizationId, targetResource.id),
                Redacted.make(encodedSecret),
              )
              .pipe(Effect.orDie);
            return plain;
          },
          asServiceStep("IssueCredentials", Schema.Record(Schema.String, Schema.String)),
        );

        const recordReady = (outputs: Readonly<Record<string, string>>) =>
          database
            .update(serviceResources)
            .set({ status: ServiceResourceStatuses.Ready, outputs, error: null, operationId: null })
            .where(
              and(
                owned(targetResource.id, operationId),
                eq(serviceResources.status, ServiceResourceStatuses.Creating),
              ),
            )
            .pipe(Effect.asVoid, Effect.orDie, asStep("RecordReady", Schema.Void));

        const recordFailed = (message: string) =>
          database
            .update(serviceResources)
            .set({ status: ServiceResourceStatuses.Failed, error: message, operationId: null })
            .where(
              and(
                owned(targetResource.id, operationId),
                eq(serviceResources.status, ServiceResourceStatuses.Creating),
              ),
            )
            .pipe(Effect.asVoid, Effect.orDie, asStep("RecordFailed", Schema.Void));

        /** Parks a delete that kept failing, with the resource's location, for a person to retry. */
        const parkDelete = (serviceLocation: ServiceLocation, message: string) =>
          deadLetter
            .park({
              organizationId: targetResource.organizationId,
              serviceAccountId: targetResource.serviceAccountId,
              sandboxId: targetResource.sandboxId,
              operationId,
              location: serviceLocation,
              resourceName: targetResource.name,
              action: DeadLetterActions.DeleteServiceResource,
              error: message,
            })
            .pipe(asStep("ParkDeadLetter", Schema.Void));

        /** The resource is gone, or parked: its secret outputs and its row go. */
        const forget = Effect.fnUntraced(
          function* () {
            yield* secretStore.delete(
              ...outputsSecretOf(targetResource.organizationId, targetResource.id),
            );
            yield* database.delete(serviceResources).where(owned(targetResource.id, operationId));
          },
          Effect.orDie,
          asStep("Forget", Schema.Void),
        );

        return {
          findResource,
          createResource,
          recordLocation,
          waitUntilReady,
          issueCredentials,
          recordReady,
          recordFailed,
          ...deleteStepsFor(targetResource),
          parkDelete,
          forget,
        };
      };

      return { readResourceOperation, parkedResourceStepsFor, deleteStepsFor, stepsFor };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServiceAccount.layer),
    Layer.provide(DeadLetter.layer),
  );
}
