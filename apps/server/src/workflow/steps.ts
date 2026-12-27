import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { ProviderError } from "../connection/provider/ProviderError.ts";
import { OutboxListener } from "../outbox/OutboxListener.ts";
import { ServiceError } from "../service/client/ServiceError.ts";
import { failureMessageOf } from "./failureMessageOf.ts";

/** A failed call to a provider or a service: whether to try again, and when its circuit opens. */
type CallError = ProviderError | ServiceError;

/**
 * A call that failed for a reason worth trying again: 3 more times, a second apart. An open
 * circuit is not tried again here: `waitingOutOpenCircuit` already waited it out.
 */
const RETRIES = 3;
const RETRY_RETRYABLE = Schedule.spaced("1 second").pipe(
  Schedule.setInputType<CallError>(),
  Schedule.while(
    ({ input, attempt }) =>
      input.retryable && input.failure !== "circuit-open" && attempt <= RETRIES,
  ),
);

/** How long a step waits for a provider whose circuit is open before it gives up. */
const OPEN_CIRCUIT_PATIENCE = Duration.minutes(10);

/** How long one attempt of a step may take unless it says otherwise. */
const STEP_TIMEOUT_MINUTES = 40;

/**
 * How often Cloudflare runs a step again after a defect (10, 20, then 40 seconds later); a typed
 * failure is the step's value and spends none. A step that still fails fails the job's attempt,
 * which the outbox runs again after its backoff (`SBX_OUTBOX_MAX_ATTEMPTS`).
 */
const STEP_RETRIES = 3;

/**
 * How Cloudflare runs a step: the timeout of one attempt, and its retries. Every step, the
 * runtime's own included, takes its configuration from here.
 */
const stepConfig = (timeoutMinutes = STEP_TIMEOUT_MINUTES) => ({
  retries: { limit: STEP_RETRIES, delay: "10 seconds", backoff: "exponential" } as const,
  timeout: `${timeoutMinutes} minutes` as const,
});
export type StepConfig = ReturnType<typeof stepConfig>;

/**
 * One attempt of a call step: its attempts inside the step, one shared wait for an open circuit,
 * and five minutes for transport and retry delays.
 */
const stepTimeout = (attemptMinutes: number | undefined, retries: boolean) => {
  if (attemptMinutes === undefined) return undefined;
  let attempts = 1;
  if (retries) attempts += RETRIES;
  return Math.ceil(attemptMinutes * attempts) + Duration.toMinutes(OPEN_CIRCUIT_PATIENCE) + 5;
};

/**
 * The Workflow instance running the current job, as the runtime hands it to the server: `run`
 * journals what `execute` answers and answers it again on a replay, and `dispatchJobs` starts the
 * jobs a step enqueued.
 * @effect-leakable-service
 */
export class WorkflowStep extends Context.Service<
  WorkflowStep,
  {
    readonly instanceId: string;
    readonly run: (
      name: string,
      config: StepConfig,
      execute: () => Promise<string>,
    ) => Promise<string>;
    readonly waitForEvent: (
      name: string,
      eventType: string,
      timeoutMinutes: number,
    ) => Promise<string | null>;
    readonly dispatchJobs: () => Promise<void>;
  }
>()("@sbx/server/workflow/WorkflowStep") {}

class WorkflowCallFailed extends Schema.TaggedError<WorkflowCallFailed>()("WorkflowCallFailed", {
  stepName: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * A step's defect as one Error whose message is its whole chain of causes: Cloudflare hands a
 * failed step back with only its message, so a cause left underneath would be lost.
 */
const asCrossingDefect = <E>(cause: Cause.Cause<E>) => {
  if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
  return Effect.die(new Error(failureMessageOf(cause)));
};

/** One of the Workflow's own calls, which fails only as a defect. */
export const workflowCall = <A>(stepName: string, call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new WorkflowCallFailed({ stepName, cause }),
  }).pipe(Effect.orDie);

/** A step that starts the jobs waiting at the head of their queues. */
export const dispatchStep = Effect.fnUntraced(function* (name: string) {
  const workflowStep = yield* WorkflowStep;
  yield* workflowCall(name, () =>
    workflowStep.run(name, stepConfig(), () => workflowStep.dispatchJobs().then(() => "null")),
  );
});

/**
 * Makes an Effect one durable step: `sandbox.readOperation(…).pipe(asStep("ReadOperationInProgress", …))`.
 * A typed failure is the step's value, so only a defect makes Cloudflare try it again. The jobs a
 * step enqueued are started by a step of their own, instead of at the minute's tick.
 */
export const asStep = <A, Encoded>(
  name: string,
  successSchema: Schema.Codec<A, Encoded>,
  timeoutMinutes?: number,
) =>
  Effect.fnUntraced(function* <R>(execute: Effect.Effect<A, never, R>) {
    const workflowStep = yield* WorkflowStep;
    const context = yield* Effect.context<R>();
    const codec = Schema.fromJsonString(Schema.toCodecJson(successSchema));
    let enqueued = false;
    const encode = execute.pipe(
      Effect.flatMap(Schema.encodeEffect(codec)),
      Effect.provideService(OutboxListener, {
        jobsEnqueued: () => {
          enqueued = true;
        },
      }),
      Effect.catchCause(asCrossingDefect),
    );
    const journaled = yield* workflowCall(name, () =>
      workflowStep.run(name, stepConfig(timeoutMinutes), () =>
        Effect.runPromiseWith(context)(encode),
      ),
    );
    if (enqueued) yield* dispatchStep(`${name}: dispatch`);
    return yield* Schema.decodeEffect(codec)(journaled).pipe(Effect.orDie);
  });

/** Waits out an open circuit until `giveUpAt` instead of spending the step's quick retries. */
const waitingOutOpenCircuit = Effect.fnUntraced(function* <A, E extends CallError>(
  call: Effect.Effect<A, E>,
  giveUpAt: number,
) {
  while (true) {
    const callResult = yield* Effect.result(call);
    if (Result.isSuccess(callResult)) return callResult.success;
    const error = callResult.failure;
    const now = yield* Clock.currentTimeMillis;
    if (error.failure !== "circuit-open" || now >= giveUpAt) {
      return yield* Effect.fromResult(callResult);
    }
    const retryAfter = error.retryAfterMilliseconds ?? 1000;
    yield* Effect.sleep(Duration.millis(Math.min(retryAfter, giveUpAt - now)));
  }
});

/**
 * A provider or service call as a durable step. It retries inside the step, so only its last answer is
 * journaled and a step needs no attempt number in its name.
 *
 * Journal typed failures as values so that business logic can record them after replay.
 */
const asCallStep =
  <E extends CallError, EncodedError>(errorSchema: Schema.Codec<E, EncodedError>) =>
  <A>(
    name: string,
    successSchema: Schema.Codec<A>,
    retrySchedule: Schedule.Schedule<unknown, E> = RETRY_RETRYABLE,
    attemptMinutes?: number,
  ) =>
    Effect.fnUntraced(
      function* (call: Effect.Effect<A, E>) {
        // One patience budget for the whole step: a retry doesn't start a new one.
        const giveUpAt =
          (yield* Clock.currentTimeMillis) + Duration.toMillis(OPEN_CIRCUIT_PATIENCE);
        return yield* waitingOutOpenCircuit(call, giveUpAt).pipe(Effect.retry(retrySchedule));
      },
      Effect.result,
      asStep(
        name,
        Schema.Result(successSchema, errorSchema),
        stepTimeout(attemptMinutes, retrySchedule === RETRY_RETRYABLE),
      ),
      Effect.flatMap(Effect.fromResult),
    );

export const asProviderStep = asCallStep(ProviderError);

export const asServiceStep = asCallStep(ServiceError);
