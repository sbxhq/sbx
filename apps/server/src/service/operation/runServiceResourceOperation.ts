import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  ServiceResourceActions,
  type ServiceResourceOperation,
  ServiceResourceTarget,
} from "../ServiceResourceOperation.ts";
import { ServiceResourceOperationSteps } from "./ServiceResourceOperationSteps.ts";

/** How an operation ended: a newer one took the resource over, or what it did. */
type ServiceResourceOutcome = Data.TaggedEnum<{
  Superseded: {};
  Gone: {};
  Made: {};
  Refused: { readonly message: string };
}>;
const ServiceResourceOutcome = Data.taggedEnum<ServiceResourceOutcome>();

/**
 * The `ServiceResourceOperation` workflow's body.
 *
 * make:   find ?? create (location recorded) ─▶ wait until ready ─▶ credentials ─▶ ready;
 *         a refusal anywhere records the resource failed, with why
 * delete: no location? find ─▶ start delete ─▶ wait until gone ─▶ forget;
 *         still failing after ten minutes: parked as a dead letter, then forget
 * parked resource (a person's retry of that dead letter):
 *         start delete ─▶ wait until gone ─▶ dead letter removed;
 *         still failing: the dead letter records the attempt and stays
 */
export const runServiceResourceOperation = Effect.fn("ServiceResourceOperation")(function* ({
  operationId,
  target: operationTarget,
}: typeof ServiceResourceOperation.Type) {
  const serviceResourceOperationSteps = yield* ServiceResourceOperationSteps;
  if (ServiceResourceTarget.guards.ParkedResource(operationTarget)) {
    const { deadLetterId, serviceAccountId, location } = operationTarget;
    const parkedSteps = serviceResourceOperationSteps.parkedResourceStepsFor(deadLetterId);
    const parkedResource = yield* parkedSteps.readParkedResource();
    if (Option.isNone(parkedResource)) return ServiceResourceOutcome.Superseded();
    const { attempts, serviceId } = parkedResource.value;
    const deleteSteps = serviceResourceOperationSteps.deleteStepsFor({
      serviceAccountId,
      serviceId,
    });
    return yield* deleteSteps.startDelete(location).pipe(
      Effect.andThen(deleteSteps.waitUntilGone(location)),
      Effect.matchEffect({
        onSuccess: () =>
          parkedSteps
            .recordRetry(attempts, Option.none())
            .pipe(Effect.as(ServiceResourceOutcome.Gone())),
        onFailure: ({ message }) =>
          parkedSteps
            .recordRetry(attempts, Option.some(message))
            .pipe(Effect.as(ServiceResourceOutcome.Refused({ message }))),
      }),
    );
  }
  const { serviceResourceId, action } = operationTarget;
  const target = yield* serviceResourceOperationSteps.readResourceOperation(
    serviceResourceId,
    operationId,
  );
  if (Option.isNone(target)) return ServiceResourceOutcome.Superseded();
  const steps = serviceResourceOperationSteps.stepsFor(target.value, operationId);

  /**
   * Always ends with the row gone: the resource deleted, or, when that still fails after ten minutes,
   * parked as a dead letter with its location (the sandbox's delete must be able to finish).
   */
  const deleteResource = Effect.fnUntraced(function* () {
    let location = Option.fromNullishOr(target.value.location);
    if (Option.isNone(location)) {
      location = yield* steps.findResource().pipe(Effect.orElseSucceed(() => Option.none()));
    }
    if (Option.isSome(location)) {
      const serviceLocation = location.value;
      yield* steps.startDelete(serviceLocation).pipe(
        Effect.andThen(steps.waitUntilGone(serviceLocation)),
        Effect.catchTag("ServiceError", ({ message }) =>
          steps.parkDelete(serviceLocation, message),
        ),
      );
    }
    yield* steps.forget();
    return ServiceResourceOutcome.Gone();
  });
  if (action === ServiceResourceActions.Delete) return yield* deleteResource();

  /** The resource an earlier attempt started, or a new one; its location is recorded at once. */
  const locateResource = Effect.fnUntraced(function* () {
    const startedLocation = yield* steps.findResource();
    if (Option.isSome(startedLocation)) {
      yield* steps.recordLocation(startedLocation.value);
      return startedLocation.value;
    }
    const created = yield* steps.createResource();
    yield* steps.recordLocation(created);
    return created;
  });

  const makeResource = Effect.fnUntraced(function* () {
    const location = target.value.location ?? (yield* locateResource());
    yield* steps.waitUntilReady(location);
    yield* steps.recordReady(yield* steps.issueCredentials(location));
    return ServiceResourceOutcome.Made();
  });

  return yield* makeResource().pipe(
    Effect.catchTag("ServiceError", ({ message }) =>
      steps.recordFailed(message).pipe(Effect.as(ServiceResourceOutcome.Refused({ message }))),
    ),
  );
});
