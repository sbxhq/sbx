import * as Category from "@distilled.cloud/core/category";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/**
 * How long one call may take before it counts as a retryable timeout. An outside API can leave a
 * request hanging (a provider's resume sent while a stop is still finishing may never be answered),
 * and a call that never returns would hold its workflow forever.
 */
const CALL_TIMEOUT = Duration.minutes(1);
export const CREATE_TIMEOUT = Duration.minutes(3);

export const CallFailure = Schema.Literals([
  "unauthorized",
  "not-found",
  "quota",
  "rejected",
  "unavailable",
  "timeout",
  "unsupported",
  "unknown",
  "circuit-open",
]);
export type CallFailure = typeof CallFailure.Type;

export type CallFailureDetails = {
  readonly operation: string;
  readonly failure: CallFailure;
  readonly retryable: boolean;
  readonly message: string;
  readonly retryAfterMilliseconds?: number;
};

/**
 * distilled tags each error with categories; they decide our failure. A `NotFound` is also matched
 * by its tag, since some of distilled's generated clients put a 404 in the bad-request category. A
 * 423 (locked, "operation in progress") is transient, so it is `unavailable` and retried.
 */
const failureOf = (error: Cause.YieldableError): CallFailure => {
  if (Category.isAuthError(error)) return "unauthorized";
  if (Category.isNotFoundError(error) || Predicate.isTagged(error, "NotFound")) return "not-found";
  if (Category.isQuotaError(error)) return "quota";
  if (Category.isTimeoutError(error)) return "timeout";
  if (Category.isTransientError(error)) return "unavailable";
  if (Category.isBadRequestError(error) || Category.isConflictError(error)) return "rejected";
  return "unknown";
};

/** What guards every call to one endpoint with one key. */
export type CallGuards = {
  readonly circuitBreaker: CircuitBreaker.CircuitBreaker;
  /** One circuit per endpoint: a self-hosted install or a region doesn't stop the others. */
  readonly circuitKey: string;
  /** Run when the endpoint refuses the key, so it is marked rejected. */
  readonly whenUnauthorized: Effect.Effect<void>;
};

/**
 * Only an endpoint that is unwell trips the circuit. An `unauthorized` answer is about one
 * organization's key, so the circuit ignores it; any other answer means the endpoint answered.
 */
const classifyCall = <A, E extends { readonly failure: CallFailure }>(
  exit: Exit.Exit<A, E>,
): CircuitBreaker.Outcome => {
  if (Exit.isSuccess(exit)) return CircuitBreaker.success;
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isNone(error)) return CircuitBreaker.ignored;
  switch (error.value.failure) {
    case "unavailable":
    case "timeout":
      return CircuitBreaker.failure();
    case "unauthorized":
      return CircuitBreaker.ignored;
    case "not-found":
    case "quota":
    case "rejected":
    case "unsupported":
    case "unknown":
    case "circuit-open":
      return CircuitBreaker.success;
  }
};

/** While another call probes a recovering endpoint, the others wait this long. */
const PROBE_WAIT = Duration.seconds(1);

const messageOf = (error: Cause.YieldableError) => error.message || String(error);

/**
 * What every call to a provider, a service or the secret store goes through, for one connection,
 * service account or secret store. A client builds it once with what its distilled operations need
 * (its credentials and the HTTP client) and pipes each operation through `asCall("pause")`, which:
 *
 * - provides that context, so the client's calls need nothing from their caller;
 * - turns the operation's typed errors into the caller's error class (`failWith`), with `failure`
 *   and `retryable`; an error already of that class (`isOwnError`) passes as it is;
 * - gives the call a deadline, after which it fails as a retryable timeout;
 * - runs it through the endpoint's circuit, which fails it at once as `circuit-open` (retryable,
 *   with when to try again) while the endpoint is known to be down.
 */
export const externalCalls =
  <R, CallError extends { readonly failure: CallFailure }>(external: {
    readonly name: string;
    readonly context: Context.Context<R>;
    readonly callGuards: CallGuards;
    readonly failWith: (details: CallFailureDetails) => CallError;
    /** The caller's own error class, as `Schema.is` gives it. */
    readonly isOwnError: Predicate.Refinement<unknown, CallError>;
  }) =>
  (operation: string, timeout: Duration.Duration = CALL_TIMEOUT) =>
  <A, E extends Cause.YieldableError>(call: Effect.Effect<A, E, R>): Effect.Effect<A, CallError> =>
    call.pipe(
      Effect.provideContext(external.context),
      Effect.mapError((error) => {
        if (external.isOwnError(error)) return error;
        return external.failWith({
          operation,
          failure: failureOf(error),
          retryable: Category.isTransientError(error) || Category.isRetryable(error),
          message: messageOf(error),
        });
      }),
      Effect.tapError((error) => {
        if (error.failure !== "unauthorized") return Effect.void;
        return external.callGuards.whenUnauthorized;
      }),
      // Workflow activities run uninterruptibly; the call opts back in so its deadline can stop it.
      Effect.interruptible,
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            external.failWith({
              operation,
              failure: "timeout",
              retryable: true,
              message: `${external.name} didn't answer ${operation} within ${Duration.format(timeout)}.`,
            }),
          ),
      }),
      external.callGuards.circuitBreaker.execute({
        key: external.callGuards.circuitKey,
        classify: classifyCall,
      }),
      Effect.mapError((error) => {
        if (!(error instanceof CircuitBreaker.CircuitBreakerError)) return error;
        let retryAfter = PROBE_WAIT;
        if (error.reason instanceof CircuitBreaker.CircuitOpen)
          retryAfter = error.reason.retryAfter;
        return external.failWith({
          operation,
          failure: "circuit-open",
          retryable: true,
          message: `${external.name} is unavailable. sbx tries it again in ${Duration.format(Duration.seconds(Math.ceil(Duration.toSeconds(retryAfter))))}.`,
          retryAfterMilliseconds: Duration.toMillis(retryAfter),
        });
      }),
    );

/**
 * The circuits for one kind of endpoint (providers, services or the secret store), one per endpoint
 * key: five failures in a row open a circuit, for 30 seconds, doubling each time up to 5 minutes.
 */
export const makeCircuitBreaker = Effect.fnUntraced(function* (kind: string) {
  const circuitBreaker = yield* CircuitBreaker.make({
    tripPolicy: CircuitBreaker.consecutive(5),
    openDuration: Schedule.min([Schedule.exponential("30 seconds"), Schedule.spaced("5 minutes")]),
  });
  yield* circuitBreaker.transitions.pipe(
    Stream.runForEach((transition) =>
      Effect.logWarning(`${kind} circuit ${transition.from} → ${transition.to}`, {
        circuit: transition.key,
      }),
    ),
    Effect.forkScoped,
  );
  return circuitBreaker;
});

/** Until when the endpoint's circuit refuses calls, or null while it lets them through. */
export const unavailableUntil = Effect.fnUntraced(function* (
  circuitBreaker: CircuitBreaker.CircuitBreaker,
  circuitKey: string,
) {
  const circuitState = yield* circuitBreaker.state(circuitKey).pipe(Effect.option);
  if (Option.isNone(circuitState) || !Predicate.isTagged(circuitState.value, "Open")) return null;
  // Once its open time is over, the next call is let through as the probe.
  if (Duration.isZero(circuitState.value.retryAfter)) return null;
  return DateTime.toDate(DateTime.addDuration(yield* DateTime.now, circuitState.value.retryAfter));
});
