import { SandboxEvents, SandboxStates, type TransientSandboxState } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { ProviderSandboxStates } from "../../connection/provider/ProviderClient.ts";
import type { RecordedPlan } from "../../service/ServiceResourceStore.ts";
import { ApplicationStart, type SandboxRun } from "../messages.ts";
import { OutcomeRecordings, type SandboxSetup } from "../operationFields.ts";
import { SandboxEvent } from "../SandboxMachine.ts";
import type { ProviderError } from "../../connection/provider/ProviderError.ts";
import { type PrepareFailed, SandboxOperationSteps } from "./SandboxOperationSteps.ts";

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
     * The VM runs, so the operation succeeds whatever its workspace did: one that couldn't be
     * prepared leaves the sandbox `unprepared`, with why, and a restart prepares it again in the same
     * VM; a prepared one starts the app in a job of its own. True when that job was stored.
     */
    const succeedWithWorkspace = Effect.fnUntraced(function* <Requirements>(
      externalId: string,
      sandboxSetup: SandboxSetup,
      readyWorkspace: Effect.Effect<ApplicationStart, PrepareFailed | ProviderError, Requirements>,
    ) {
      // A plain sandbox has no workspace: SSH, and it is ready.
      if (sandboxSetup.plain === true) {
        yield* steps.startSsh(externalId);
        yield* steps.recordPlainReady();
        return false;
      }
      const workspace = yield* readyWorkspace.pipe(
        Effect.map(Result.succeed),
        Effect.catchTag("PrepareFailed", (prepareFailed) =>
          Effect.succeed(Result.fail(prepareFailed.message)),
        ),
      );
      if (Result.isSuccess(workspace)) {
        const readyRecording = yield* steps.recordWorkspaceReady(workspace.success);
        return readyRecording === OutcomeRecordings.Recorded;
      }
      const succeededRecording = yield* steps.recordSucceeded();
      if (succeededRecording === OutcomeRecordings.Recorded) {
        yield* steps.recordWorkspaceUnprepared(externalId, sandboxSetup, workspace.failure);
      }
      return false;
    });

    const createSandbox = Effect.fn("SandboxOperation.createSandbox")(function* (
      sandboxSetup: SandboxSetup,
      recordedPlan: RecordedPlan,
    ) {
      yield* steps.recordStartStep("machine");
      const [newestCommit, createdExternalId] = yield* Effect.all(
        [steps.readNewestCommit(sandboxSetup), steps.createProviderSandbox(sandboxSetup)],
        { concurrency: "unbounded" },
      );
      const recordedProviderSandbox = yield* recordStartedProviderSandbox(createdExternalId);
      if (Option.isNone(recordedProviderSandbox)) return false;
      const reachedRunning = yield* steps
        .waitForProviderSandboxState(ProviderSandboxStates.Running, createdExternalId)
        .pipe(Effect.result);
      if (Result.isFailure(reachedRunning)) {
        // Destroyed or parked, the provider sandbox is no longer the sandbox's: a restart makes a new one.
        yield* steps.destroyOrParkProviderSandbox(createdExternalId);
        yield* steps.recordFailed({
          message: reachedRunning.failure.message,
          releasesProviderSandbox: true,
        });
        return false;
      }
      return yield* succeedWithWorkspace(
        createdExternalId,
        sandboxSetup,
        steps
          .prepareNewWorkspace(createdExternalId, sandboxSetup, newestCommit)
          .pipe(Effect.as(ApplicationStart.cases.Prepared.make({ recordedPlan }))),
      );
    });

    /**
     * Keeps the recorded provider sandbox unless it is gone or `failed` (then creates a new one),
     * stops a setup still running in it, and prepares its workspace again for the app's job.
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
      yield* steps.recordStartStep("machine");
      let runningExternalId = recordedExternalId;
      if (
        providerSandboxState.value === ProviderSandboxStates.Pausing ||
        providerSandboxState.value === ProviderSandboxStates.Paused
      ) {
        const resumedProviderSandbox = yield* resumeAndRecordProviderSandbox(recordedExternalId);
        if (Option.isNone(resumedProviderSandbox)) return false;
        runningExternalId = resumedProviderSandbox.value;
      }
      yield* steps.waitForProviderSandboxState(ProviderSandboxStates.Running, runningExternalId);
      yield* steps.stopSetup(runningExternalId);
      return yield* succeedWithWorkspace(
        runningExternalId,
        sandboxSetup,
        steps
          .prepareWorkspace(runningExternalId, sandboxSetup)
          .pipe(Effect.as(ApplicationStart.cases.Prepared.make({ recordedPlan }))),
      );
    });

    const pauseSandbox = Effect.fn("SandboxOperation.pauseSandbox")(function* () {
      const externalId = yield* steps.requireRecordedExternalId();
      const providerSandboxState = yield* steps.readProviderSandboxState(externalId);
      if (
        Option.isSome(providerSandboxState) &&
        providerSandboxState.value === ProviderSandboxStates.Running
      ) {
        yield* steps.stopSetup(externalId);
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
        if (Option.isNone(resumedProviderSandbox)) return false;
        runningExternalId = resumedProviderSandbox.value;
      }
      yield* steps.waitForProviderSandboxState(ProviderSandboxStates.Running, runningExternalId);
      return yield* succeedWithWorkspace(
        runningExternalId,
        sandboxSetup,
        steps
          .resumeWorkspace(runningExternalId, sandboxSetup)
          .pipe(Effect.map((resumed) => ApplicationStart.cases.Resumed.make(resumed))),
      );
    });

    /**
     * Never ends in `failed`: destroying tries again until it succeeds. The resources go after the VM,
     * so nothing still running loses its data, all at the same time.
     */
    const deleteSandbox = Effect.fn("SandboxOperation.deleteSandbox")(function* () {
      const reportedPullRequest = yield* sandboxOperationSteps.readPullRequest(sandboxId);
      yield* steps.destroyProviderSandboxes();
      yield* steps.closeTunnel();
      const resourceDeletes = yield* steps.markServiceResourcesDeleting();
      yield* sandboxOperationSteps.awaitServiceResourcesDeleted(resourceDeletes);
      yield* steps.recordSucceeded();
      if (reportedPullRequest !== null) {
        yield* sandboxOperationSteps.reportPullRequestDeleted(reportedPullRequest);
      }
    });

    /**
     * A pull request's sandbox tells the pull request as it starts and once it runs, then restarts
     * on a push that came meanwhile. Once the app's job is stored, that job tells it when the app
     * is up; otherwise the operation does, and a failure is told where the operation records it.
     */
    const reportingToPullRequest = Effect.fnUntraced(function* <Failure, Requirements>(
      sandboxSetup: SandboxSetup,
      startingOperation: Effect.Effect<boolean, Failure, Requirements>,
    ) {
      const pullRequest = sandboxSetup.pullRequest ?? null;
      if (pullRequest === null) return yield* startingOperation;
      yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestStarted");
      const applicationStarted = yield* startingOperation;
      if (applicationStarted) return applicationStarted;
      yield* sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestDone");
      yield* sandboxOperationSteps.followPullRequestHead(sandboxId, pullRequest.head);
      return applicationStarted;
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
                return yield* createSandbox(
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
            .recordOutcome(
              sandboxId,
              SandboxEvent[SandboxEvents.Failed]({
                operationId,
                message: error.message,
                releasesProviderSandbox: false,
              }),
            )
            .pipe(
              Effect.andThen(
                sandboxOperationSteps.reportPullRequest(sandboxId, "ReportPullRequestFailed"),
              ),
            ),
        ),
      ),
    ),
);
