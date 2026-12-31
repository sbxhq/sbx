import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import type { RecordedPlan } from "../../service/ServiceResourceStore.ts";
import { ApplicationStart, type SandboxApplication } from "../messages.ts";
import type { ApplicationPhase, BriefedApplicationState } from "./applicationBriefingOf.ts";
import { PrepareFailed, SandboxOperationSteps, startEnvOf } from "./SandboxOperationSteps.ts";

/**
 * A `SandboxApplication` job's body: the app of a sandbox whose workspace is ready, beside the
 * sandbox's operations. Before each phase it reads the sandbox again, and ends, recording nothing,
 * once an operation moved it on from the revision the job was stored at.
 */
export const runSandboxApplication = Effect.fn("SandboxApplication")(function* ({
  sandboxId,
  operationId,
  revision,
  applicationStart,
}: typeof SandboxApplication.Type) {
  const sandboxOperationSteps = yield* SandboxOperationSteps;
  const stillCurrent = (name: string) =>
    sandboxOperationSteps
      .readApplicationInProgress(sandboxId, revision, name)
      .pipe(Effect.map(Option.isSome));

  const applicationInProgress = yield* sandboxOperationSteps.readApplicationInProgress(
    sandboxId,
    revision,
    "ReadApplicationInProgress",
  );
  if (Option.isNone(applicationInProgress)) return;
  const { externalId } = applicationInProgress.value;

  const ready = yield* Effect.all({
    steps: sandboxOperationSteps.stepsFor(sandboxId, operationId, {
      ...applicationInProgress.value,
      operation: null,
    }),
    sandboxSetup: sandboxOperationSteps.readSandboxSetup(sandboxId),
  }).pipe(Effect.result);
  // Without its connection or its setup there is no VM to tell: the sandbox says why.
  if (Result.isFailure(ready)) {
    if (!(yield* stillCurrent("ReadBeforeApplicationFailure"))) return;
    return yield* sandboxOperationSteps.recordApplicationState(
      sandboxId,
      revision,
      "failed",
      ready.failure.message,
    );
  }
  const { steps, sandboxSetup } = ready.success;
  // The phase it is in, which a failure names; and whether this start runs setup, which a resume
  // whose processes kept running knows once it read the env they need now.
  const progress: { phase: ApplicationPhase; runsSetup: boolean } = {
    phase: "AwaitServiceResources",
    runsSetup:
      ApplicationStart.guards.Prepared(applicationStart) ||
      applicationStart.booted ||
      applicationStart.movedHead,
  };
  const tell = (
    briefedApplicationState: BriefedApplicationState,
    phase: ApplicationPhase | null,
    detail: string | null,
  ) =>
    steps.writeApplicationState(externalId, sandboxSetup, {
      name: `WriteApplicationState(${briefedApplicationState}, ${phase ?? "done"})`,
      revision,
      applicationState: briefedApplicationState,
      phase,
      detail,
      runsSetup: progress.runsSetup,
    });

  /**
   * Fills in the env's service outputs and the repository's variables for the app's commands;
   * a resource that isn't ready fails it with its refusal, and so does a reference without a
   * value.
   */
  const useServiceOutputs = Effect.fnUntraced(function* () {
    const { outputs, refusals } = yield* steps.readServiceOutputs();
    if (refusals.length > 0) return yield* new PrepareFailed({ message: refusals.join("\n") });
    const repositoryVariables = yield* steps.readRepositoryVariables();
    const { serviceEnv, serviceSecrets, unfilled } = startEnvOf(
      sandboxSetup.env,
      outputs,
      repositoryVariables.env,
    );
    if (unfilled.length > 0) {
      return yield* new PrepareFailed({
        message: `These name a service output or a variable that has no value (the resource isn't ready, its service has no such output, or the repository has no such variable):\n${unfilled.join("\n")}`,
      });
    }
    steps.useServiceEnv(serviceEnv, serviceSecrets, repositoryVariables);
  });

  /** Every resource the app uses, before its first command; a refused one fails the app, with why. */
  const awaitServiceResources = Effect.fnUntraced(function* (recordedPlan: RecordedPlan) {
    const awaitedResources = yield* sandboxOperationSteps.awaitServiceResources(
      sandboxId,
      revision,
      recordedPlan.await,
    );
    const refusals = [
      ...recordedPlan.refusals,
      ...awaitedResources.flatMap(({ name, refusal }) => {
        if (refusal === null) return [];
        return [`services.${name}: ${refusal}`];
      }),
    ];
    if (refusals.length > 0) return yield* new PrepareFailed({ message: refusals.join("\n") });
  });

  /**
   * The plan a create or restart recorded. A resume makes no resources, but a pause doesn't stop
   * those still being made, so it awaits them; none when there is nothing to wait for.
   */
  const planToAwait = Effect.fnUntraced(function* () {
    if (ApplicationStart.guards.Prepared(applicationStart)) {
      return Option.some(applicationStart.recordedPlan);
    }
    const beingMade = yield* sandboxOperationSteps.readServiceResourcesBeingMade(sandboxId);
    if (beingMade.length === 0) return Option.none<RecordedPlan>();
    return Option.some<RecordedPlan>({ await: beingMade, refusals: [] });
  });

  /** What the health check found; none when the sandbox moved on meanwhile. */
  const startApplication = Effect.fnUntraced(function* () {
    const recordedPlan = yield* planToAwait();
    if (Option.isSome(recordedPlan)) {
      yield* tell("starting", progress.phase, null);
      yield* sandboxOperationSteps.recordApplicationStartStep(sandboxId, revision, "services");
      yield* awaitServiceResources(recordedPlan.value);
    }
    // A resume reads the outputs again too: the processes' config is written on every start, and
    // outputs are never stored in the VM.
    yield* useServiceOutputs();
    if (!(yield* stillCurrent("ReadBeforeStartingApplication"))) return Option.none();
    progress.phase = "StartApplication";
    if (!progress.runsSetup) {
      progress.runsSetup = !(yield* steps.readProcessesCurrent(externalId, sandboxSetup));
    }
    yield* tell("starting", progress.phase, null);
    yield* steps.startApplication(externalId, sandboxSetup, revision, progress.runsSetup);
    if (!(yield* stillCurrent("ReadBeforeHealthCheck"))) return Option.none();
    progress.phase = "CheckHealth";
    return Option.some(yield* steps.checkHealth(externalId, sandboxSetup, revision));
  });

  const checkedApplication = yield* startApplication().pipe(
    Effect.catchTag(["PrepareFailed", "ProviderError"], (error) =>
      Effect.succeedSome({ applicationState: "failed" as const, message: error.message }),
    ),
  );
  if (Option.isNone(checkedApplication)) return;
  const { applicationState, message } = checkedApplication.value;
  // A health check can take minutes, and a restart meanwhile starts the app anew: nothing to say.
  if (!(yield* stillCurrent("ReadBeforeRecordingApplicationState"))) return;
  yield* sandboxOperationSteps.recordApplicationState(
    sandboxId,
    revision,
    applicationState,
    message,
  );
  let failedPhase: ApplicationPhase | null = null;
  if (applicationState === "failed") failedPhase = progress.phase;
  yield* tell(applicationState, failedPhase, message);
  const pullRequest = sandboxSetup.pullRequest ?? null;
  if (pullRequest === null) return;
  yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestDone");
  if (applicationState === "failed") return;
  yield* sandboxOperationSteps.followPullRequestHead(sandboxId, pullRequest.head);
});
