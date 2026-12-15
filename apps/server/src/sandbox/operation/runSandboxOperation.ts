import { SandboxEvents, SandboxStates, type TransientSandboxState } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { ProviderSandboxStates } from "../../connection/provider/ProviderClient.ts";
import type { RecordedPlan } from "../../service/ServiceResourceStore.ts";
import type { SandboxRun } from "../messages.ts";
import { OutcomeRecordings, type SandboxSetup } from "../operationFields.ts";
import type { ProviderError } from "../../connection/provider/ProviderError.ts";
import { PrepareFailed, SandboxOperationSteps, serviceEnvOf } from "./SandboxOperationSteps.ts";

/**
 * A `SandboxRun` job's body: the order of its steps and the decisions between them. What each
 * step does is in `SandboxOperationSteps`.
 */
export const runSandboxOperation = Effect.fn("SandboxOperation")(
  function* ({ sandboxId, operationId }: typeof SandboxRun.Type) {
    const sandboxOperationSteps = yield* SandboxOperationSteps;
    const operationInProgress = yield* sandboxOperationSteps.readOperationInProgress(
      sandboxId,
      operationId,
    );
    if (Option.isNone(operationInProgress)) return;
    const { operation, externalId: recordedExternalId } = operationInProgress.value;
    const steps = yield* sandboxOperationSteps.stepsFor(
      sandboxId,
      operationId,
      operationInProgress.value,
    );

    /**
     * Records a VM the operation started (by a create, or a resume into a new VM); none when the
     * operation lost the sandbox meanwhile. A retried call can start a second one, so every other
     * labelled one goes once this is recorded.
     */
    const recordStartedProviderSandbox = Effect.fnUntraced(function* (startedExternalId: string) {
      const provisionedRecording = yield* steps.recordProvisioned(startedExternalId);
      if (provisionedRecording === OutcomeRecordings.Stale) {
        // Only a delete takes over, so none of this sandbox's provider sandboxes is kept.
        yield* steps.destroyUnrecordedProviderSandboxes(startedExternalId);
        return Option.none<string>();
      }
      yield* steps.destroyLeaks(startedExternalId);
      return Option.some(startedExternalId);
    });

    /**
     * Resumes the VM and returns the one the sandbox runs on afterwards, recorded like a create's;
     * none when the operation lost the sandbox.
     */
    const resumeAndRecordProviderSandbox = Effect.fnUntraced(function* (externalId: string) {
      const resumedExternalId = yield* steps.resumeProviderSandbox(externalId);
      if (resumedExternalId === externalId) return Option.some(externalId);
      return yield* recordStartedProviderSandbox(resumedExternalId);
    });

    /**
     * Fills in the env's service outputs and the repository's variables for the app's commands; a
     * service output without a value fails it.
     */
    const useServiceOutputs = Effect.fnUntraced(function* (sandboxSetup: SandboxSetup) {
      const { serviceEnv, serviceSecrets, unfilled } = serviceEnvOf(
        sandboxSetup.env,
        yield* steps.readServiceOutputs(),
      );
      if (unfilled.length > 0) {
        return yield* new PrepareFailed({
          message: `These name a service output that has no value (the resource isn't ready, or its service has no such output):\n${unfilled.join("\n")}`,
        });
      }
      steps.useServiceEnv(serviceEnv, serviceSecrets, yield* steps.readRepositoryVariables());
    });

    /**
     * Waits for every resource the app uses before its first command; a refused one is the
     * application's failure, with why, and a restart tries it again.
     */
    const awaitServiceResources = Effect.fnUntraced(function* (
      recordedPlan: RecordedPlan,
      sandboxSetup: SandboxSetup,
    ) {
      const awaitedResources = yield* sandboxOperationSteps.awaitServiceResources(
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
      yield* useServiceOutputs(sandboxSetup);
    });

    /**
     * The VM runs, so the operation succeeds whatever the app did: an app that couldn't start is
     * the application's failure, with why, and a restart sets it up again in the same VM. Only
     * while the sandbox is still this operation's.
     */
    const succeedWithApplication = Effect.fnUntraced(function* <Requirements>(
      externalId: string,
      sandboxSetup: SandboxSetup,
      startApplication: Effect.Effect<void, PrepareFailed | ProviderError, Requirements>,
    ) {
      const applicationFailure = yield* startApplication.pipe(
        Effect.as(Option.none<string>()),
        Effect.catchTag("PrepareFailed", (prepareFailed) =>
          Effect.succeedSome(prepareFailed.message),
        ),
      );
      const succeededRecording = yield* steps.recordSucceeded();
      if (succeededRecording !== OutcomeRecordings.Recorded) return;
      if (Option.isSome(applicationFailure)) {
        return yield* steps.recordApplicationFailed(applicationFailure.value);
      }
      yield* steps.checkHealth(externalId, sandboxSetup);
    });

    const createSandbox = Effect.fn("SandboxOperation.createSandbox")(function* (
      sandboxSetup: SandboxSetup,
      recordedPlan: RecordedPlan,
    ) {
      const createdExternalId = yield* steps.createProviderSandbox(sandboxSetup);
      const recordedProviderSandbox = yield* recordStartedProviderSandbox(createdExternalId);
      if (Option.isNone(recordedProviderSandbox)) return;
      const reachedRunning = yield* steps
        .waitForProviderSandboxState(ProviderSandboxStates.Running, createdExternalId)
        .pipe(Effect.result);
      if (Result.isFailure(reachedRunning)) {
        // Destroyed or parked, the provider sandbox is no longer the sandbox's: a restart makes a new one.
        yield* steps.destroyOrParkProviderSandbox(createdExternalId);
        return yield* steps.recordFailed({
          message: reachedRunning.failure.message,
          releasesProviderSandbox: true,
        });
      }
      yield* succeedWithApplication(
        createdExternalId,
        sandboxSetup,
        awaitServiceResources(recordedPlan, sandboxSetup).pipe(
          Effect.andThen(steps.prepareApplication(createdExternalId, sandboxSetup, true)),
        ),
      );
    });

    /**
     * Keeps the recorded provider sandbox unless it is gone or `failed` (then creates a new one),
     * and sets the app up again in it: `setup`, then the processes.
     */
    const restartSandbox = Effect.fn("SandboxOperation.restartSandbox")(function* (
      sandboxSetup: SandboxSetup,
    ) {
      const recordedPlan = yield* steps.recordServiceResources(sandboxSetup);
      if (recordedExternalId === null) return yield* createSandbox(sandboxSetup, recordedPlan);
      const providerSandboxState = yield* steps.readProviderSandboxState(recordedExternalId);
      if (
        Option.isNone(providerSandboxState) ||
        providerSandboxState.value === ProviderSandboxStates.Failed
      ) {
        return yield* createSandbox(sandboxSetup, recordedPlan);
      }
      let runningExternalId = recordedExternalId;
      if (
        providerSandboxState.value === ProviderSandboxStates.Pausing ||
        providerSandboxState.value === ProviderSandboxStates.Paused
      ) {
        const resumedProviderSandbox = yield* resumeAndRecordProviderSandbox(recordedExternalId);
        if (Option.isNone(resumedProviderSandbox)) return;
        runningExternalId = resumedProviderSandbox.value;
      }
      yield* steps.waitForProviderSandboxState(ProviderSandboxStates.Running, runningExternalId);
      yield* succeedWithApplication(
        runningExternalId,
        sandboxSetup,
        awaitServiceResources(recordedPlan, sandboxSetup).pipe(
          Effect.andThen(steps.prepareApplication(runningExternalId, sandboxSetup, false)),
        ),
      );
    });

    const pauseSandbox = Effect.fn("SandboxOperation.pauseSandbox")(function* () {
      const externalId = yield* steps.requireRecordedExternalId();
      const providerSandboxState = yield* steps.readProviderSandboxState(externalId);
      if (
        Option.isSome(providerSandboxState) &&
        providerSandboxState.value === ProviderSandboxStates.Running
      ) {
        yield* steps.stopRunner(externalId);
      }
      if (
        Option.isSome(providerSandboxState) &&
        providerSandboxState.value !== ProviderSandboxStates.Paused
      ) {
        yield* steps.pauseProviderSandbox(externalId);
      }
      yield* steps.waitForProviderSandboxState(ProviderSandboxStates.Paused, externalId);
      yield* steps.recordSucceeded();
      yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestDone");
    });

    const resumeSandbox = Effect.fn("SandboxOperation.resumeSandbox")(function* (
      sandboxSetup: SandboxSetup,
    ) {
      const externalId = yield* steps.requireRecordedExternalId();
      const providerSandboxState = yield* steps.readProviderSandboxState(externalId);
      let runningExternalId = externalId;
      if (
        Option.isSome(providerSandboxState) &&
        providerSandboxState.value !== ProviderSandboxStates.Running
      ) {
        const resumedProviderSandbox = yield* resumeAndRecordProviderSandbox(externalId);
        if (Option.isNone(resumedProviderSandbox)) return;
        runningExternalId = resumedProviderSandbox.value;
      }
      yield* steps.waitForProviderSandboxState(ProviderSandboxStates.Running, runningExternalId);
      // A resume neither makes nor awaits resources; it reads their outputs again because the
      // processes' config is written on every start and outputs are never stored in the VM.
      yield* succeedWithApplication(
        runningExternalId,
        sandboxSetup,
        useServiceOutputs(sandboxSetup).pipe(
          Effect.andThen(steps.resumeApplication(runningExternalId, sandboxSetup)),
        ),
      );
    });

    /**
     * Never ends in `failed`: destroying tries again until it succeeds. The resources go after the VM,
     * so nothing still running loses its data, all at the same time.
     */
    const deleteSandbox = Effect.fn("SandboxOperation.deleteSandbox")(function* () {
      const reportedPullRequest = yield* sandboxOperationSteps.readPullRequest(sandboxId);
      yield* steps.destroyProviderSandboxes();
      const resourceDeletes = yield* steps.markServiceResourcesDeleting();
      yield* sandboxOperationSteps.awaitServiceResourcesDeleted(resourceDeletes);
      yield* steps.recordSucceeded();
      if (reportedPullRequest !== null) {
        yield* sandboxOperationSteps.reportPullRequestDeleted(reportedPullRequest);
      }
    });

    /**
     * A pull request's sandbox tells the pull request as it starts and once it runs, then restarts
     * on a push that came meanwhile. A failure is told where the operation records it.
     */
    const reportingToPullRequest = Effect.fnUntraced(function* <Failure, Requirements>(
      sandboxSetup: SandboxSetup,
      startingOperation: Effect.Effect<void, Failure, Requirements>,
    ) {
      const pullRequest = sandboxSetup.pullRequest ?? null;
      if (pullRequest === null) return yield* startingOperation;
      yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestStarted");
      yield* startingOperation;
      yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestDone");
      yield* sandboxOperationSteps.followPullRequestHead(sandboxId, pullRequest.head);
    });

    // Run the operation the sandbox's transient state asks for.

    const runTransition = (transientSandboxState: TransientSandboxState) => {
      switch (transientSandboxState) {
        case SandboxStates.Creating:
          return Effect.gen(function* () {
            const sandboxSetup = yield* sandboxOperationSteps.readSandboxSetup(sandboxId);
            return yield* reportingToPullRequest(
              sandboxSetup,
              Effect.gen(function* () {
                yield* createSandbox(
                  sandboxSetup,
                  yield* steps.recordServiceResources(sandboxSetup),
                );
              }),
            );
          });
        case SandboxStates.Restarting:
          return Effect.gen(function* () {
            const sandboxSetup = yield* sandboxOperationSteps.readSandboxSetup(sandboxId);
            return yield* reportingToPullRequest(sandboxSetup, restartSandbox(sandboxSetup));
          });
        case SandboxStates.Pausing:
          return pauseSandbox();
        case SandboxStates.Resuming:
          return Effect.gen(function* () {
            const sandboxSetup = yield* sandboxOperationSteps.readSandboxSetup(sandboxId);
            return yield* reportingToPullRequest(sandboxSetup, resumeSandbox(sandboxSetup));
          });
        case SandboxStates.Updating:
          return steps.updateEnvironment();
        case SandboxStates.Deleting:
          return deleteSandbox();
      }
    };

    return yield* runTransition(operation);
  },
  // A provider failure, a connection whose key is gone, or a sandbox that can't be set up at all
  // (no base image) fails the operation.
  (sandboxOperation, { sandboxId, operationId }) =>
    sandboxOperation.pipe(
      Effect.catchTag(["ProviderError", "NoConnection", "PrepareFailed"], (error) =>
        SandboxOperationSteps.use((sandboxOperationSteps) =>
          sandboxOperationSteps
            .recordOutcome(sandboxId, {
              _tag: SandboxEvents.Failed,
              operationId,
              message: error.message,
              releasesProviderSandbox: false,
            })
            .pipe(
              Effect.andThen(
                sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestFailed"),
              ),
            ),
        ),
      ),
    ),
);
