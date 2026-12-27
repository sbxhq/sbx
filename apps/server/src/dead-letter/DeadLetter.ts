import {
  type DeadLetterAction,
  DeadLetterActions,
  type DeadLetterId,
  DeadLetterNotFound,
  DeadLetterTarget,
  type JobId,
  newOperationId,
  type OperationId,
  type OrganizationId,
  type ConnectionId,
  type ProviderId,
  type SandboxId,
  type ServiceAccountId,
  type ServiceId,
} from "@sbx/contract";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Database } from "../database/Database.ts";
import { providers, connections } from "../connection/schema.ts";
import type { ServiceLocation } from "../service/client/ServiceClient.ts";
import { serviceAccounts, services } from "../service/schema.ts";
import {
  ServiceResourceOperation,
  ServiceResourceOperationJob,
  ServiceResourceTarget,
} from "../service/ServiceResourceOperation.ts";
import { Outbox, type StoredJob } from "../outbox/Outbox.ts";
import { DeadLetterRetry, DeadLetterRetryJob } from "./DeadLetterRetry.ts";
import { deadLetters } from "./schema.ts";

/**
 * A dead letter's target as the API shows it: the check on the table keeps a row to exactly one,
 * so a row matching neither is a defect.
 */
const detailsOf = Effect.fnUntraced(function* <
  Parked extends {
    readonly connectionId: ConnectionId | null;
    readonly providerId: ProviderId | null;
    readonly providerName: string | null;
    readonly serviceAccountId: ServiceAccountId | null;
    readonly serviceId: ServiceId | null;
    readonly serviceName: string | null;
    readonly externalId: string | null;
    readonly resourceName: string | null;
    readonly job: StoredJob | null;
  },
>(parked: Parked) {
  const {
    connectionId,
    providerId,
    providerName,
    serviceAccountId,
    serviceId,
    serviceName,
    externalId,
    resourceName,
    job,
    ...rest
  } = parked;
  if (job !== null) {
    return {
      ...rest,
      target: DeadLetterTarget.cases.Job.make({ kind: job.kind, queue: job.queue, name: "sbx" }),
      subject: `${job.kind} for ${job.queue}`,
    };
  }
  if (connectionId !== null && providerId !== null && providerName !== null) {
    return {
      ...rest,
      target: DeadLetterTarget.cases.Connection.make({
        connectionId,
        providerId,
        name: providerName,
      }),
      subject: externalId ?? "",
    };
  }
  if (serviceAccountId !== null && serviceId !== null && serviceName !== null) {
    return {
      ...rest,
      target: DeadLetterTarget.cases.ServiceAccount.make({
        serviceAccountId,
        serviceId,
        name: serviceName,
      }),
      subject: `services.${resourceName ?? ""}`,
    };
  }
  return yield* Effect.die("A dead letter has no connection, service account or job.");
});

export class DeadLetter extends Context.Service<DeadLetter>()(
  "@sbx/server/dead-letter/DeadLetter",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const outbox = yield* Outbox;

      /** The dead letters that match, newest first, each with its target. */
      const findDeadLetters = (condition: SQL | undefined) =>
        database
          .select({
            id: deadLetters.id,
            connectionId: deadLetters.connectionId,
            providerId: connections.providerId,
            providerName: providers.name,
            serviceAccountId: deadLetters.serviceAccountId,
            serviceId: serviceAccounts.serviceId,
            serviceName: services.name,
            sandboxId: deadLetters.sandboxId,
            operationId: deadLetters.operationId,
            externalId: deadLetters.externalId,
            resourceName: deadLetters.resourceName,
            job: deadLetters.job,
            action: deadLetters.action,
            error: deadLetters.error,
            attempts: deadLetters.attempts,
            retrying: sql<boolean>`${deadLetters.retryRequestedAt} is not null`,
            retryRequestedAt: deadLetters.retryRequestedAt,
            createdAt: deadLetters.createdAt,
            lastAttemptAt: deadLetters.lastAttemptAt,
          })
          .from(deadLetters)
          .leftJoin(connections, eq(connections.id, deadLetters.connectionId))
          .leftJoin(providers, eq(providers.id, connections.providerId))
          .leftJoin(serviceAccounts, eq(serviceAccounts.id, deadLetters.serviceAccountId))
          .leftJoin(services, eq(services.id, serviceAccounts.serviceId))
          .where(condition)
          .orderBy(desc(deadLetters.createdAt))
          .pipe(Effect.orDie, Effect.flatMap(Effect.forEach((parked) => detailsOf(parked))));

      const get = Effect.fn("DeadLetter.get")(function* (
        organizationId: OrganizationId,
        deadLetterId: DeadLetterId,
      ) {
        const [deadLetterDetails] = yield* findDeadLetters(
          and(eq(deadLetters.id, deadLetterId), eq(deadLetters.organizationId, organizationId)),
        );
        if (deadLetterDetails === undefined) {
          return yield* new DeadLetterNotFound({ message: "There is no such dead letter." });
        }
        return deadLetterDetails;
      });

      /** Parks a failed call; parking the same operation's call again changes nothing. */
      const park = Effect.fn("DeadLetter.park")(function* (
        parkedCall: {
          readonly organizationId: OrganizationId;
          readonly sandboxId: SandboxId;
          readonly operationId: OperationId;
          readonly action: DeadLetterAction;
          readonly error: string;
        } & (
          | { readonly connectionId: ConnectionId; readonly externalId: string }
          | {
              readonly serviceAccountId: ServiceAccountId;
              readonly location: ServiceLocation;
              readonly resourceName: string;
            }
        ),
      ) {
        yield* database
          .insert(deadLetters)
          .values(parkedCall)
          .onConflictDoNothing()
          .pipe(Effect.orDie);
        yield* Effect.logError("A call failed after all its retries; parked it", parkedCall);
      });

      /**
       * Parks a job that failed every retry, for a person to enqueue again or dismiss; a job that
       * answers to a dead letter records its attempt there instead. A job no organization owns is
       * only logged: a reconcile sends its work again.
       */
      const parkJob = Effect.fn("DeadLetter.parkJob")(function* (
        startedJob: StoredJob & { readonly id: JobId; readonly deadLetterId: DeadLetterId | null },
        error: string,
      ) {
        const { id, deadLetterId, ...storedJob } = startedJob;
        if (deadLetterId !== null) {
          const lastAttemptAt = DateTime.toDate(yield* DateTime.now);
          return yield* database
            .update(deadLetters)
            .set({
              error,
              attempts: sql`${deadLetters.attempts} + 1`,
              lastAttemptAt,
              retryRequestedAt: null,
            })
            .where(eq(deadLetters.id, deadLetterId))
            .pipe(Effect.asVoid, Effect.orDie);
        }
        const logged = { jobId: id, kind: storedJob.kind, queue: storedJob.queue, error };
        if (storedJob.organizationId === null) {
          return yield* Effect.logError("A job failed after all its retries; dropped it", logged);
        }
        yield* database
          .insert(deadLetters)
          .values({
            organizationId: storedJob.organizationId,
            action: DeadLetterActions.RunJob,
            jobId: id,
            job: storedJob,
            error,
          })
          .onConflictDoNothing()
          .pipe(Effect.orDie);
        yield* Effect.logError("A job failed after all its retries; parked it", logged);
      });

      /** A job a person's retry enqueued again worked: its dead letter goes. */
      const jobRetried = Effect.fn("DeadLetter.jobRetried")(function* (deadLetterId: DeadLetterId) {
        yield* database
          .delete(deadLetters)
          .where(eq(deadLetters.id, deadLetterId))
          .pipe(Effect.orDie);
      });

      const list = Effect.fn("DeadLetter.list")(function* (organizationId: OrganizationId) {
        return yield* findDeadLetters(eq(deadLetters.organizationId, organizationId));
      });

      /** Starts one retry; asking again while it runs changes nothing. */
      const requestRetry = Effect.fn("DeadLetter.requestRetry")(function* (
        organizationId: OrganizationId,
        deadLetterId: DeadLetterId,
      ) {
        const deadLetterDetails = yield* get(organizationId, deadLetterId);
        if (deadLetterDetails.retrying) return deadLetterDetails;
        // The request and its job are written together (a transactional outbox).
        // A resource's delete is retried by the resource workflow, so it waits until the resource is gone.
        const retryRequestedAt = DateTime.toDate(yield* DateTime.now);
        yield* Effect.gen(function* () {
          const [requestedDeadLetter] = yield* database
            .update(deadLetters)
            .set({ retryRequestedAt })
            .where(and(eq(deadLetters.id, deadLetterId), isNull(deadLetters.retryRequestedAt)))
            .returning({
              attempts: deadLetters.attempts,
              serviceAccountId: deadLetters.serviceAccountId,
              location: deadLetters.location,
              job: deadLetters.job,
            })
            .pipe(Effect.orDie);
          if (requestedDeadLetter === undefined) return;
          const { serviceAccountId, location, job } = requestedDeadLetter;
          const attempt = requestedDeadLetter.attempts + 1;
          if (job !== null) return yield* outbox.requeue(job, attempt, deadLetterId);
          if (serviceAccountId !== null && location !== null) {
            const operationId = newOperationId();
            return yield* outbox.enqueue(ServiceResourceOperationJob, {
              queue: `dead-letter:${deadLetterId}`,
              deduplicationKey: operationId,
              organizationId,
              payload: ServiceResourceOperation.make({
                operationId,
                target: ServiceResourceTarget.cases.ParkedResource.make({
                  deadLetterId,
                  serviceAccountId,
                  location,
                }),
              }),
            });
          }
          yield* outbox.enqueue(DeadLetterRetryJob, {
            queue: `dead-letter:${deadLetterId}`,
            deduplicationKey: `${deadLetterId}:${attempt}`,
            organizationId,
            payload: DeadLetterRetry.make({ deadLetterId, attempt }),
          });
        }).pipe(outbox.withTransaction);
        return { ...deadLetterDetails, retrying: true, retryRequestedAt };
      });

      const dismiss = Effect.fn("DeadLetter.dismiss")(function* (
        organizationId: OrganizationId,
        deadLetterId: DeadLetterId,
      ) {
        const dismissedDeadLetters = yield* database
          .delete(deadLetters)
          .where(
            and(eq(deadLetters.id, deadLetterId), eq(deadLetters.organizationId, organizationId)),
          )
          .returning({ id: deadLetters.id })
          .pipe(Effect.orDie);
        if (dismissedDeadLetters.length === 0) {
          return yield* new DeadLetterNotFound({ message: "There is no such dead letter." });
        }
      });

      /** A parked resource's account, while its dead letter is there. */
      const readParkedResource = Effect.fnUntraced(function* (deadLetterId: DeadLetterId) {
        const [parkedResource] = yield* database
          .select({
            serviceAccountId: serviceAccounts.id,
            serviceId: serviceAccounts.serviceId,
            attempts: deadLetters.attempts,
          })
          .from(deadLetters)
          .innerJoin(serviceAccounts, eq(serviceAccounts.id, deadLetters.serviceAccountId))
          .where(eq(deadLetters.id, deadLetterId))
          .pipe(Effect.orDie);
        return Option.fromNullishOr(parkedResource);
      });

      /** Removes the dead letter when its retry worked, else records the attempt and why. */
      const recordAttempt = Effect.fnUntraced(function* (
        deadLetterId: DeadLetterId,
        attempts: number,
        failure: Option.Option<string>,
      ) {
        if (Option.isNone(failure)) {
          return yield* database
            .delete(deadLetters)
            .where(eq(deadLetters.id, deadLetterId))
            .pipe(Effect.asVoid);
        }
        const lastAttemptAt = DateTime.toDate(yield* DateTime.now);
        yield* database
          .update(deadLetters)
          .set({
            error: failure.value,
            attempts: attempts + 1,
            lastAttemptAt,
            retryRequestedAt: null,
          })
          .where(eq(deadLetters.id, deadLetterId));
      }, Effect.orDie);

      /** A parked VM while its dead letter is there; a parked resource has its own workflow. */
      const readParkedProviderSandbox = Effect.fnUntraced(function* (deadLetterId: DeadLetterId) {
        const [storedDeadLetter] = yield* database
          .select()
          .from(deadLetters)
          .where(eq(deadLetters.id, deadLetterId))
          .pipe(Effect.orDie);
        if (storedDeadLetter === undefined) return Option.none();
        const { connectionId, externalId, attempts } = storedDeadLetter;
        if (
          storedDeadLetter.action !== DeadLetterActions.DestroyProviderSandbox ||
          connectionId === null ||
          externalId === null
        ) {
          return yield* Effect.die("A dead letter has no target for its action.");
        }
        return Option.some({ connectionId, externalId, attempts });
      });

      const connectionHasDeadLetters = Effect.fn("DeadLetter.connectionHasDeadLetters")(function* (
        connectionId: ConnectionId,
      ) {
        const [parked] = yield* database
          .select({ id: deadLetters.id })
          .from(deadLetters)
          .where(eq(deadLetters.connectionId, connectionId))
          .limit(1)
          .pipe(Effect.orDie);
        return parked !== undefined;
      });

      const serviceAccountHasDeadLetters = Effect.fn("DeadLetter.serviceAccountHasDeadLetters")(
        function* (serviceAccountId: ServiceAccountId) {
          const [parked] = yield* database
            .select({ id: deadLetters.id })
            .from(deadLetters)
            .where(eq(deadLetters.serviceAccountId, serviceAccountId))
            .limit(1)
            .pipe(Effect.orDie);
          return parked !== undefined;
        },
      );

      return {
        park,
        parkJob,
        jobRetried,
        list,
        requestRetry,
        dismiss,
        readParkedProviderSandbox,
        readParkedResource,
        recordAttempt,
        connectionHasDeadLetters,
        serviceAccountHasDeadLetters,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
  );
}
