import { DeadLetterId, type JobId, OrganizationId } from "@sbx/contract";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { OrganizationDeletionJob } from "./account/OrganizationDeletion.ts";
import { OrganizationDeletionSteps } from "./account/operation/OrganizationDeletionSteps.ts";
import { runOrganizationDeletion } from "./account/operation/runOrganizationDeletion.ts";
import { AccountJobs } from "./account/worker/AccountJobs.ts";
import { AgentAccount } from "./agent/AgentAccount.ts";
import { AgentDispatch } from "./agent/AgentDispatch.ts";
import { AgentControllers } from "./agent/AgentControllers.ts";
import { AgentControllerSyncJob } from "./agent/messages.ts";
import { BillingSyncJob, BillingTrialJob, PlanCleanupJob } from "./billing/messages.ts";
import { BillingPlan } from "./billing/BillingPlan.ts";
import { BillingJobs } from "./billing/worker/BillingJobs.ts";
import { Connection } from "./connection/Connection.ts";
import { type ScheduledJobName, scheduledJobsAt } from "./cron.ts";
import { DeadLetter } from "./dead-letter/DeadLetter.ts";
import { DeadLetterRetryJob } from "./dead-letter/DeadLetterRetry.ts";
import { runDeadLetterRetry } from "./dead-letter/runDeadLetterRetry.ts";
import { GitHubApplyJob } from "./github/messages.ts";
import { GitHubJobs } from "./github/worker/GitHubJobs.ts";
import { Image } from "./image/Image.ts";
import { ImageOperationJob } from "./image/ImageOperation.ts";
import { ImageOperationSteps } from "./image/operation/ImageOperationSteps.ts";
import { runImageOperation } from "./image/operation/runImageOperation.ts";
import { type JobClaim, Outbox } from "./outbox/Outbox.ts";
import type { OutboxJob } from "./outbox/OutboxJob.ts";
import { Template } from "./repository/Template.ts";
import { TunnelCloseJob } from "./tunnel/messages.ts";
import { Tunnel } from "./tunnel/Tunnel.ts";
import {
  SandboxApplicationJob,
  SandboxDestroyLeaksJob,
  SandboxObserveJob,
  SandboxRunJob,
} from "./sandbox/messages.ts";
import { runSandboxApplication } from "./sandbox/operation/runSandboxApplication.ts";
import { runSandboxOperation } from "./sandbox/operation/runSandboxOperation.ts";
import { SandboxOperationSteps } from "./sandbox/operation/SandboxOperationSteps.ts";
import { SandboxJobs } from "./sandbox/worker/SandboxJobs.ts";
import { SandboxObserver } from "./sandbox/worker/SandboxObserver.ts";
import { runServiceResourceOperation } from "./service/operation/runServiceResourceOperation.ts";
import { ServiceResourceOperationSteps } from "./service/operation/ServiceResourceOperationSteps.ts";
import { ServiceResourceOperationJob } from "./service/ServiceResourceOperation.ts";
import { runWebhookOperation } from "./webhook/operation/runWebhookOperation.ts";
import { WebhookOperationSteps } from "./webhook/operation/WebhookOperationSteps.ts";
import { WebhookOperationJob } from "./webhook/WebhookOperation.ts";
import type { WorkflowSignal } from "./workflow/signals.ts";
import { failureMessageOf } from "./workflow/failureMessageOf.ts";
import { asStep, dispatchStep, workflowCall, type WorkflowStep } from "./workflow/steps.ts";

export const JobServices = Layer.mergeAll(
  Outbox.layer,
  DeadLetter.layer,
  Connection.layer,
  SandboxOperationSteps.layer,
  Image.layer,
  ImageOperationSteps.layer,
  WebhookOperationSteps.layer,
  ServiceResourceOperationSteps.layer,
  SandboxObserver.layer,
  SandboxJobs.layer,
  BillingPlan.layer,
  BillingJobs.layer,
  GitHubJobs.layer,
  Template.layer,
  AgentAccount.layer,
  AgentDispatch.layer,
  Tunnel.layer,
  OrganizationDeletionSteps.layer,
  AccountJobs.layer,
);

const bodyOf =
  <Kind extends string, Payload, Encoded, A, R>(
    outboxJob: OutboxJob<Kind, Payload, Encoded>,
    run: (payload: Payload) => Effect.Effect<A, never, R>,
  ) =>
  (payload: Schema.Json) =>
    Schema.decodeEffect(Schema.toCodecJson(outboxJob.payload))(payload).pipe(
      Effect.orDie,
      Effect.flatMap(run),
      Effect.asVoid,
    );

/** A job whose whole body is one step, safe to run again: it reads before it writes. */
const asOneStep =
  (kind: string) =>
  <A, E, R>(body: Effect.Effect<A, E, R>) =>
    body.pipe(Effect.asVoid, Effect.orDie, asStep(kind, Schema.Void));

const jobBodies = {
  [SandboxRunJob.kind]: bodyOf(SandboxRunJob, runSandboxOperation),
  [SandboxApplicationJob.kind]: bodyOf(SandboxApplicationJob, runSandboxApplication),
  [ImageOperationJob.kind]: bodyOf(ImageOperationJob, runImageOperation),
  [WebhookOperationJob.kind]: bodyOf(WebhookOperationJob, runWebhookOperation),
  [ServiceResourceOperationJob.kind]: bodyOf(
    ServiceResourceOperationJob,
    runServiceResourceOperation,
  ),
  [DeadLetterRetryJob.kind]: bodyOf(DeadLetterRetryJob, runDeadLetterRetry),
  [OrganizationDeletionJob.kind]: bodyOf(OrganizationDeletionJob, runOrganizationDeletion),
  [SandboxObserveJob.kind]: bodyOf(SandboxObserveJob, (observation) =>
    SandboxObserver.use((sandboxObserver) =>
      sandboxObserver.observeProviderSandbox(observation),
    ).pipe(asOneStep(SandboxObserveJob.kind)),
  ),
  [SandboxDestroyLeaksJob.kind]: bodyOf(SandboxDestroyLeaksJob, ({ sandboxId }) =>
    SandboxJobs.use((sandboxJobs) => sandboxJobs.destroySandboxLeaks(sandboxId)).pipe(
      asOneStep(SandboxDestroyLeaksJob.kind),
    ),
  ),
  [TunnelCloseJob.kind]: bodyOf(TunnelCloseJob, ({ sandboxId, tunnelId }) =>
    Tunnel.use((tunnel) => tunnel.closeIfIdle(sandboxId, tunnelId)).pipe(
      asOneStep(TunnelCloseJob.kind),
    ),
  ),
  [BillingSyncJob.kind]: bodyOf(BillingSyncJob, ({ organizationId }) =>
    BillingJobs.use((billingJobs) => billingJobs.syncOrganization(organizationId)).pipe(
      asOneStep(BillingSyncJob.kind),
    ),
  ),
  [PlanCleanupJob.kind]: bodyOf(PlanCleanupJob, ({ organizationId }) =>
    BillingJobs.use((billingJobs) => billingJobs.cleanUpPlan(organizationId)).pipe(
      asOneStep(PlanCleanupJob.kind),
    ),
  ),
  [BillingTrialJob.kind]: bodyOf(BillingTrialJob, ({ organizationId }) =>
    BillingPlan.use((billingPlan) => billingPlan.startTrial(organizationId)).pipe(
      asOneStep(BillingTrialJob.kind),
    ),
  ),
  [GitHubApplyJob.kind]: bodyOf(GitHubApplyJob, ({ gitHubEvent }) =>
    GitHubJobs.use((githubJobs) => githubJobs.applyEvent(gitHubEvent)).pipe(
      asOneStep(GitHubApplyJob.kind),
    ),
  ),
  [AgentControllerSyncJob.kind]: bodyOf(AgentControllerSyncJob, ({ agentAccountId }) =>
    AgentControllers.use((agentControllers) =>
      workflowCall(AgentControllerSyncJob.kind, () => agentControllers.sync(agentAccountId)),
    ).pipe(asOneStep(AgentControllerSyncJob.kind)),
  ),
};

const JobKind = Schema.Literals(Record.keys(jobBodies));
const decodeJobKind = Schema.decodeUnknownEffect(JobKind);

type JobRequirements =
  | Layer.Success<typeof JobServices>
  | WorkflowStep
  | WorkflowSignal
  | AgentControllers;

const bodyFor = (
  jobKind: typeof JobKind.Type,
): ((payload: Schema.Json) => Effect.Effect<void, never, JobRequirements>) => jobBodies[jobKind];

const StartedJob = Schema.Struct({
  kind: Schema.String,
  queue: Schema.String,
  deduplicationKey: Schema.String,
  instanceId: Schema.String,
  organizationId: Schema.NullOr(OrganizationId),
  payload: Schema.Json,
  deadLetterId: Schema.NullOr(DeadLetterId),
});

/**
 * Where a job that failed every attempt ends: a dead letter, or, for an image, its own row, which
 * would say `building` with nothing building it. That row shows why and can be built again, so the
 * image needs no dead letter besides.
 */
export const giveUpJob = Effect.fn("giveUpJob")(function* (
  jobId: JobId,
  startedJob: typeof StartedJob.Type,
  failure: string,
) {
  if (startedJob.kind !== ImageOperationJob.kind) {
    const deadLetter = yield* DeadLetter;
    return yield* deadLetter.parkJob({ id: jobId, ...startedJob }, failure);
  }
  const { imageId, operationId } = yield* Schema.decodeEffect(
    Schema.toCodecJson(ImageOperationJob.payload),
  )(startedJob.payload).pipe(Effect.orDie);
  const image = yield* Image;
  yield* image.recordFailed(imageId, operationId, failure);
  yield* Effect.logError("An image's build failed after all its retries", {
    jobId,
    imageId,
    failure,
  });
});

/** One attempt at a job; `Start` answers none once a newer claim owns it, so a stale attempt ends there. */
export const runJob = Effect.fn("runJob")(function* (jobClaim: JobClaim) {
  const outbox = yield* Outbox;
  const deadLetter = yield* DeadLetter;
  const startedJob = yield* outbox.start(jobClaim).pipe(asStep("Start", Schema.Option(StartedJob)));
  if (Option.isNone(startedJob)) return;
  const { kind, payload, deadLetterId } = startedJob.value;
  const bodyExit = yield* decodeJobKind(kind).pipe(
    Effect.orDie,
    Effect.flatMap((jobKind) => bodyFor(jobKind)(payload)),
    Effect.exit,
  );
  if (Exit.isFailure(bodyExit) && Cause.hasInterruptsOnly(bodyExit.cause)) {
    return yield* Effect.interrupt;
  }
  const finish = Effect.gen(function* () {
    if (Exit.isSuccess(bodyExit)) {
      const completed = yield* outbox.complete(jobClaim);
      if (completed && deadLetterId !== null) yield* deadLetter.jobRetried(deadLetterId);
      return;
    }
    const failure = failureMessageOf(bodyExit.cause);
    const released = yield* outbox.fail(jobClaim);
    if (released === "rescheduled") {
      return yield* Effect.logWarning("A job's attempt failed; it runs again after its backoff", {
        ...jobClaim,
        kind,
        failure,
      });
    }
    if (yield* outbox.complete(jobClaim)) {
      yield* giveUpJob(jobClaim.jobId, startedJob.value, failure);
    }
  });
  yield* finish.pipe(outbox.withTransaction, asStep("Finish", Schema.Void));
  yield* dispatchStep("Dispatch");
});

const scheduledJobsFor = (
  scheduledTime: number,
): Record<ScheduledJobName, Effect.Effect<void, never, Layer.Success<typeof JobServices>>> => ({
  SandboxIdlePause: SandboxJobs.use((sandboxJobs) => sandboxJobs.pauseUnusedSandboxes()),
  OrganizationDeletionResume: AccountJobs.use((accountJobs) =>
    accountJobs.resumeOrganizationDeletions(),
  ),
  SandboxReconcile: SandboxJobs.use((sandboxJobs) => sandboxJobs.reconcile),
  OutboxRetention: Outbox.use((outbox) => outbox.prune()),
  GitHubReconcile: GitHubJobs.use((githubJobs) => githubJobs.reconcile()).pipe(Effect.orDie),
  BillingReconcile: BillingJobs.use((billingJobs) => billingJobs.reconcile(scheduledTime)).pipe(
    Effect.orDie,
  ),
  AgentControllerReconcile: AgentAccount.use((agentAccount) => agentAccount.reconcileControllers()),
  AgentSessionCleanup: AgentDispatch.use((agentDispatch) => agentDispatch.deletePausedSessions()),
  BaseImageRebuild: Connection.use((connection) => connection.rebuildBehindBaseImages()),
  TunnelIdleClose: Tunnel.use((tunnel) => tunnel.closeIdle()).pipe(Effect.orDie),
  TemplateRefresh: Template.use((template) => template.refreshBehindTemplates()).pipe(Effect.orDie),
});

/** The jobs due every minute rarely have work, so they look first; the others always run. */
const hasWork = (scheduledJobName: ScheduledJobName) => {
  if (scheduledJobName === "SandboxIdlePause") {
    return SandboxJobs.use((sandboxJobs) => sandboxJobs.anyUnusedSandboxes());
  }
  if (scheduledJobName === "OrganizationDeletionResume") {
    return AccountJobs.use((accountJobs) => accountJobs.anyOrganizationDeletions);
  }
  return Effect.succeed(true);
};

/** A quiet minute starts no Workflow. */
export const maintenanceDue = Effect.fn("maintenanceDue")(function* (scheduledTime: number) {
  for (const name of scheduledJobsAt(scheduledTime)) {
    if (yield* hasWork(name)) return true;
  }
  return false;
});

/** One scheduled job failing every retry doesn't stop the others. */
export const runMaintenance = Effect.fn("runMaintenance")(function* (scheduledTime: number) {
  const scheduledJobs = scheduledJobsFor(scheduledTime);
  yield* Effect.forEach(
    scheduledJobsAt(scheduledTime),
    (name) =>
      scheduledJobs[name].pipe(
        asStep(name, Schema.Void),
        Effect.catchCause((cause) =>
          Effect.logError("A scheduled job failed after all its retries", { name, cause }),
        ),
      ),
    { discard: true },
  );
  yield* dispatchStep("Dispatch");
});
