import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import { AgentAccountId } from "@sbx/contract";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpEffect, HttpServer, type HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type * as Socket from "effect/socket/Socket";
import * as Crypto from "node:crypto";

import { AgentAccount } from "./agent/AgentAccount.ts";
import { AgentControllers } from "./agent/AgentControllers.ts";
import { Auth } from "./auth/Auth.ts";
import { EdgeCache, type EdgeCacheStore } from "./cache/EdgeCache.ts";
import { minuteOf } from "./cron.ts";
import { DeadLetter } from "./dead-letter/DeadLetter.ts";
import { InvocationDatabase, makeInvocationConnections } from "./database/InvocationDatabase.ts";
import { AfterResponse } from "./http/AfterResponse.ts";
import { WorkerWebSockets } from "./http/webSockets.ts";
import { JobClaim, Outbox } from "./outbox/Outbox.ts";
import { OutboxListener } from "./outbox/OutboxListener.ts";
import { ServerConfig } from "./ServerConfig.ts";
import { JobServices, maintenanceDue, runJob, runMaintenance } from "./workerJobs.ts";
import { workerHttp } from "./workerHttp.ts";
import { WorkflowSignal } from "./workflow/signals.ts";
import { WorkflowStep } from "./workflow/steps.ts";

export type { EdgeCacheStore };

export type WorkflowInstances = {
  /** Starts an instance; `false` when one with this id already exists. */
  readonly create: (
    instanceId: string,
    params: Readonly<Record<string, string | number>>,
  ) => Promise<boolean>;
  readonly status: (instanceId: string) => Promise<string>;
  /** From the beginning, or from the step `fromStep`, keeping every step before it. */
  readonly restart: (instanceId: string, fromStep: string | null) => Promise<void>;
  /** Sends an event; an instance that has already finished takes no notice. */
  readonly sendEvent: (instanceId: string, eventType: string, payload: string) => Promise<void>;
};

export type WorkflowRun = Omit<WorkflowStep["Service"], "dispatchJobs">;

export type WebSocketPairs = {
  readonly accept: (protocol: string | null) => {
    readonly webSocket: Socket.WebSocketLike;
    readonly response: Response;
  };
  readonly connect: (
    url: string,
    headers: Readonly<Record<string, string>>,
  ) => Promise<{ readonly webSocket: Socket.WebSocketLike; readonly protocol: string | null }>;
};

export type WorkerBindings = {
  readonly env: Readonly<Record<string, string>>;
  readonly operations: WorkflowInstances;
  readonly maintenance: WorkflowInstances;
  readonly edgeCache: EdgeCacheStore | null;
};

/** Built once per isolate, so it must hold no socket: workerd ties a socket to one invocation. */
const IsolateServices = Layer.mergeAll(JobServices, Auth.layer, ServerConfig.layer).pipe(
  Layer.provideMerge(HttpServer.layerServices),
);

const makeIsolate = Effect.fnUntraced(function* (env: Readonly<Record<string, string>>) {
  const memoMap = yield* Layer.makeMemoMap;
  const scope = yield* Scope.make();
  const services = yield* Layer.buildWithMemoMap(
    IsolateServices.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))),
    memoMap,
    scope,
  ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
  const httpHandler = yield* workerHttp.pipe(
    Effect.provideContext(services),
    Effect.provideService(Layer.CurrentMemoMap, memoMap),
    Effect.provideService(Scope.Scope, scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
  return {
    services,
    handle: HttpEffect.toWebHandlerWith<
      Layer.Success<typeof IsolateServices>,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >(services)(httpHandler),
    databaseUrl: Context.get(services, ServerConfig).databaseUrl,
    scope,
  };
});

type Isolate = Effect.Success<ReturnType<typeof makeIsolate>>;

let builtIsolate: Isolate | undefined;

/**
 * workerd cancels an invocation left waiting on another's work, so each invocation builds its own
 * until one is kept.
 */
const isolateOf = async (env: Readonly<Record<string, string>>) => {
  if (builtIsolate !== undefined) return builtIsolate;
  const isolate = await Effect.runPromise(makeIsolate(env));
  if (builtIsolate === undefined) {
    builtIsolate = isolate;
    return isolate;
  }
  await Effect.runPromise(Scope.close(isolate.scope, Exit.void));
  return builtIsolate;
};

const invocationContext = (isolate: Isolate) => {
  const connections = makeInvocationConnections(isolate.databaseUrl);
  return { connections, context: Context.make(InvocationDatabase, connections) };
};

const runInIsolate = <A, R>(
  isolate: Isolate,
  context: Context.Context<R>,
  effect: Effect.Effect<A, never, Layer.Success<typeof IsolateServices> | R>,
) => Effect.runPromiseWith(isolate.services)(effect.pipe(Effect.provideContext(context)));

class WorkflowBindingFailed extends Schema.TaggedError<WorkflowBindingFailed>()(
  "WorkflowBindingFailed",
  { cause: Schema.Defect() },
) {}

const bindingCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new WorkflowBindingFailed({ cause }) }).pipe(
    Effect.orDie,
  );

const DISPATCH_BATCH = 10;

const InstanceStatuses = {
  Restart: ["errored"],
  Failed: ["terminated"],
} as const;

const isOneOf = (statuses: ReadonlyArray<string>) => Schema.is(Schema.Literals(statuses));

/** From `Finish` keeps every journaled step; an instance that never reached it has no such step. */
const restartAttempt = Effect.fnUntraced(function* (
  workflowInstances: WorkflowInstances,
  instanceId: string,
) {
  yield* bindingCall(() => workflowInstances.restart(instanceId, "Finish")).pipe(
    Effect.catchCause(() => bindingCall(() => workflowInstances.restart(instanceId, null))),
  );
});

const dispatchJobs = Effect.fn("dispatchJobs")(
  function* (workflowInstances: WorkflowInstances) {
    const outbox = yield* Outbox;
    const deadLetter = yield* DeadLetter;
    const claimedBy = `dispatch-${Crypto.randomUUID()}`;
    const claims = yield* outbox.claim(claimedBy, DISPATCH_BATCH);
    yield* Effect.forEach(
      claims,
      Effect.fnUntraced(
        function* ({ instanceId, ...jobClaim }) {
          const created = yield* bindingCall(() => workflowInstances.create(instanceId, jobClaim));
          if (!created)
            yield* Effect.logWarning("A job's attempt already had an instance", jobClaim);
        },
        Effect.catchCause((cause) => Effect.logError("Starting a job's attempt failed", { cause })),
      ),
      { concurrency: 4, discard: true },
    );
    const startedJobs = yield* outbox.inspect(DISPATCH_BATCH);
    yield* Effect.forEach(
      startedJobs,
      Effect.fnUntraced(
        function* ({ instanceId, ...jobClaim }) {
          const status = yield* bindingCall(() => workflowInstances.status(instanceId));
          if (isOneOf(InstanceStatuses.Restart)(status)) {
            return yield* restartAttempt(workflowInstances, instanceId);
          }
          if (!isOneOf(InstanceStatuses.Failed)(status)) return;
          yield* Effect.gen(function* () {
            if ((yield* outbox.fail(jobClaim)) === "rescheduled") return;
            const terminatedJob = yield* outbox.start(jobClaim);
            if (Option.isNone(terminatedJob) || !(yield* outbox.complete(jobClaim))) return;
            yield* deadLetter.parkJob(
              { id: jobClaim.jobId, ...terminatedJob.value },
              "Its Workflow instance was terminated before it finished.",
            );
          }).pipe(outbox.withTransaction);
        },
        Effect.catchCause((cause) =>
          Effect.logError("Looking at a job's attempt failed", { cause }),
        ),
      ),
      { concurrency: 4, discard: true },
    );
  },
  Effect.catchCause((cause) => Effect.logError("Dispatching the outbox failed", { cause })),
);

/** Inside `waitUntil`'s 30 seconds after the response, with room to close the connections. */
const AFTER_RESPONSE_DEADLINE = Duration.seconds(20);

export const fetch = async (
  request: Request,
  workerBindings: WorkerBindings,
  webSocketPairs: WebSocketPairs,
  waitUntil: (promise: Promise<void>) => void,
): Promise<Response> => {
  const isolate = await isolateOf(workerBindings.env);
  const upgrade = Promise.withResolvers<Response>();
  let enqueued = false;
  const deferred: Array<Effect.Effect<void>> = [];
  const { connections, context: databaseContext } = invocationContext(isolate);
  const context = databaseContext.pipe(
    Context.add(OutboxListener, {
      jobsEnqueued: () => {
        enqueued = true;
      },
    }),
    Context.add(WorkerWebSockets, {
      accept: (protocol: string | null) => {
        const accepted = webSocketPairs.accept(protocol);
        upgrade.resolve(accepted.response);
        return accepted.webSocket;
      },
      connect: webSocketPairs.connect,
    }),
    Context.add(EdgeCache, workerBindings.edgeCache),
    Context.add(AfterResponse, {
      defer: (effect: Effect.Effect<void>) =>
        Effect.sync(() => {
          deferred.push(effect);
        }),
    }),
  );
  const handled = isolate.handle(request, context);
  // Deferred work runs with the request's context, at once, and never holds up dispatch.
  const afterResponseContext = context.pipe(
    Context.add(AfterResponse, { defer: (effect: Effect.Effect<void>) => effect }),
  );
  // An upgrade answers at once while the relay keeps running on the request's connections.
  const finished = handled
    .then(async () => {
      const deferredWork = runInIsolate(
        isolate,
        afterResponseContext,
        Effect.forEach(
          deferred,
          (effect) =>
            effect.pipe(
              Effect.timeout(AFTER_RESPONSE_DEADLINE),
              Effect.catchCause((cause) =>
                Effect.logError("Work after a response failed", { cause }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        ),
      );
      if (enqueued) {
        await runInIsolate(isolate, databaseContext, dispatchJobs(workerBindings.operations));
      }
      await deferredWork;
    })
    .finally(() => Effect.runPromise(connections.close));
  waitUntil(finished);
  return Promise.race([upgrade.promise, handled]);
};

const MaintenanceParams = Schema.Struct({ scheduledTime: Schema.Finite });

const workflowContext = (
  workflowRun: WorkflowRun,
  workerBindings: WorkerBindings,
  isolate: Isolate,
) => {
  const { connections, context } = invocationContext(isolate);
  return {
    connections,
    context: context.pipe(
      Context.add(WorkflowStep, {
        ...workflowRun,
        dispatchJobs: () => runInIsolate(isolate, context, dispatchJobs(workerBindings.operations)),
      }),
      Context.add(WorkflowSignal, workerBindings.operations.sendEvent),
    ),
  };
};

export const runOperation = async (
  params: Readonly<Record<string, string | number>>,
  workflowRun: WorkflowRun,
  workerBindings: WorkerBindings,
  agentControllers: AgentControllers["Service"],
) => {
  const isolate = await isolateOf(workerBindings.env);
  const jobClaim = Schema.decodeUnknownSync(JobClaim)(params);
  const { connections, context } = workflowContext(workflowRun, workerBindings, isolate);
  await runInIsolate(
    isolate,
    context.pipe(Context.add(AgentControllers, agentControllers)),
    runJob(jobClaim).pipe(Effect.ensuring(connections.close)),
  );
};

/** What an account's controller starts with, for its Durable Object; null once it shouldn't run. */
export const agentControllerToRun = async (
  agentAccountId: string,
  workerBindings: WorkerBindings,
) => {
  const isolate = await isolateOf(workerBindings.env);
  const { connections, context } = invocationContext(isolate);
  const readController = Effect.gen(function* () {
    const typedAgentAccountId = yield* Schema.decodeEffect(AgentAccountId)(agentAccountId).pipe(
      Effect.orDie,
    );
    const controllerToRun = yield* AgentAccount.use((agentAccount) =>
      agentAccount.controllerToRun(typedAgentAccountId),
    );
    if (Option.isNone(controllerToRun)) return null;
    const { vendorId, dispatchKey } = controllerToRun.value;
    return { vendorId, dispatchKey: Redacted.value(dispatchKey) };
  });
  return runInIsolate(isolate, context, readController.pipe(Effect.ensuring(connections.close)));
};

export const runScheduled = async (
  params: Readonly<Record<string, string | number>>,
  workflowRun: WorkflowRun,
  workerBindings: WorkerBindings,
) => {
  const isolate = await isolateOf(workerBindings.env);
  const { scheduledTime } = Schema.decodeUnknownSync(MaintenanceParams)(params);
  const { connections, context } = workflowContext(workflowRun, workerBindings, isolate);
  await runInIsolate(
    isolate,
    context,
    runMaintenance(scheduledTime).pipe(Effect.ensuring(connections.close)),
  );
};

/** Dispatching every minute also delivers again a claim whose Workflow never started. */
export const scheduled = async (scheduledTime: number, workerBindings: WorkerBindings) => {
  const isolate = await isolateOf(workerBindings.env);
  const { connections, context } = invocationContext(isolate);
  const tick = Effect.gen(function* () {
    yield* dispatchJobs(workerBindings.operations);
    if (!(yield* maintenanceDue(scheduledTime))) return;
    const minute = minuteOf(scheduledTime);
    yield* bindingCall(() =>
      workerBindings.maintenance.create(`maintenance-${minute}`, { scheduledTime: minute }),
    );
  });
  await runInIsolate(
    isolate,
    context,
    tick.pipe(
      Effect.catchCause((cause) => Effect.logError("The minute's tick failed", { cause })),
      Effect.ensuring(connections.close),
    ),
  );
};
