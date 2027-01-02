import {
  DeadLetterActions,
  EnvReference,
  expandEnvReferences,
  namesStartReference,
  type OperationId,
  type ProviderId,
  type SandboxId,
  SandboxEvents,
  SandboxStates,
  type StartStep,
  SSHD_PORT,
  PROCESS_API_PORT,
  WEBSOCAT_PORT,
  PROBE_PROCESS,
  SANDBOX_HOME,
  APPLICATION_ENV_FILE,
  APPLICATION_ENV_HOOK,
  LOGIN_USERS,
  MACHINE_START_MINUTES,
  SETUP_TIMEOUT_MINUTES,
} from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { Connection } from "../../connection/Connection.ts";
import { type ImageStep, replayImageSteps } from "../../connection/provider/image.ts";
import {
  ANONYMOUS_ACCESS,
  gitAuthorizationEnvOf,
  refusalNoteOf,
  repositoryAccessOf,
} from "../../github/gitAccess.ts";
import { GitHub } from "../../github/GitHub.ts";
import { GitHubApp } from "../../github/GitHubApp.ts";
import { RepositoryVariable } from "../../repository/RepositoryVariable.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import {
  afterParallelFileCheck,
  checkoutBranchCommandOf,
  checkoutCommitCommandOf,
  fetchUnlessAtCommand,
  fingerprintOf,
} from "../../repository/templateBuild.ts";
import {
  CommandResult,
  outputTailOf,
  ProviderSandboxObservations,
  ProviderSandboxState,
  ProviderSandboxStates,
  StartingDetail,
} from "../../connection/provider/ProviderClient.ts";
import { ProviderError } from "../../connection/provider/ProviderError.ts";
import { type CommandEnvValue, shellQuote } from "../../connection/provider/shell.ts";
import type { CallFailure } from "../../external/calls.ts";
import { DeadLetter } from "../../dead-letter/DeadLetter.ts";
import {
  AwaitedResource,
  RecordedPlan,
  ResourceOperation,
  type ServiceOutputs,
  ServiceResourceStore,
} from "../../service/ServiceResourceStore.ts";
import { waitForProvider } from "../../workflow/signals.ts";
import { asProviderStep, asStep } from "../../workflow/steps.ts";
import type { ApplicationStart } from "../messages.ts";
import { type Outcome, SandboxEvent } from "../SandboxMachine.ts";
import {
  ApplicationInProgress,
  OperationInProgress,
  OutcomeRecording,
  SandboxSetup,
  type WaitTarget,
} from "../operationFields.ts";
import { PullRequestReport, ReportedPullRequest } from "../PullRequestReport.ts";
import { SandboxCredential } from "../SandboxCredential.ts";
import { Actor, SandboxStore } from "../SandboxStore.ts";
import { healthCheckOf, processComposeConfigOf } from "./processComposeConfigOf.ts";
import stopRunnerScript from "../../agent/scripts/stop-runner.sh" with { type: "text" };
import checkHealthScript from "./scripts/check-health.sh" with { type: "text" };
import markPreparedScript from "./scripts/mark-prepared.sh" with { type: "text" };
import readPreparedScript from "./scripts/read-prepared.sh" with { type: "text" };
import readProcessesCurrentScript from "./scripts/read-processes-current.sh" with { type: "text" };
import readProcessesRunningScript from "./scripts/read-processes-running.sh" with { type: "text" };
import sbxGitHubScript from "./scripts/sbx-github.sh" with { type: "text" };
import setupScript from "./scripts/setup.sh" with { type: "text" };
import startProcessesScript from "./scripts/start-processes.sh" with { type: "text" };
import startSshScript from "./scripts/start-ssh.sh" with { type: "text" };
import stopProcessesScript from "./scripts/stop-processes.sh" with { type: "text" };
import writeApplicationEnvScript from "./scripts/write-application-env.sh" with { type: "text" };
import stopSetupScript from "./scripts/stop-setup.sh" with { type: "text" };
import applicationNoticeScript from "./scripts/application-notice.sh" with { type: "text" };
import sbxAppScript from "./scripts/sbx-app.sh" with { type: "text" };
import writeApplicationStateScript from "./scripts/write-application-state.sh" with { type: "text" };
import {
  type ApplicationPhase,
  applicationBriefingOf,
  type BriefedApplicationState,
} from "./applicationBriefingOf.ts";
import { applicationNoticeHookOf } from "./applicationNoticeHookOf.ts";
import { previewEnvNameOf } from "../../preview/previewAddress.ts";
import writeGitHubAccessScript from "./scripts/write-github-access.sh" with { type: "text" };
import startTunnelScript from "./scripts/start-tunnel.sh" with { type: "text" };
import { Tunnel } from "../../tunnel/Tunnel.ts";
import { CLOUDFLARED_SHA256, CLOUDFLARED_VERSION } from "../../tunnel/connector.ts";

// Retries and polling.

/**
 * A delete, or cleaning up after a create a delete took over, never gives up: any failure is
 * tried again after 5 seconds, doubling up to 10 minutes.
 */
const RETRY_UNTIL_DONE = Schedule.min([
  Schedule.exponential("5 seconds"),
  Schedule.spaced("10 minutes"),
]);

/**
 * Cleaning up after a create that never got running: any failure is tried again after 5 seconds,
 * doubling, for up to 10 minutes, to ride out a provider outage without holding the sandbox's
 * queue (a delete behind it) for long. If it still fails, it becomes a dead letter.
 */
const RETRY_FOR_TEN_MINUTES = Schedule.exponential("5 seconds").pipe(
  Schedule.upTo({ duration: "10 minutes" }),
);

/** While a provider sandbox is still `starting` or `pausing`, until `waitLimitOf` ends the wait. */
const TRANSITION_POLLING = Schedule.spaced("1 second");

/**
 * How long a wait may go without progress. A provider can be at work and say nothing new: one was
 * measured going through hard links for 2 minutes once its copy was done, and more files take longer.
 */
const STALLED_AFTER = Duration.minutes(5);

/** The longest a start may take, however steadily it moves. */
const START_LIMIT = Duration.minutes(MACHINE_START_MINUTES);

/** One wait for a provider event; a state read and how far the start is come after each. */
const EVENT_WAIT_TIME = Duration.minutes(1);

/** How often a polled start reads how far it is, beside its state. */
const STARTING_DETAIL_INTERVAL = Duration.seconds(5);

/**
 * A step that runs the app's own commands (setup, starting, health) isn't retried. A crash can
 * still replay one, even one that finished before its result was journaled, so they must be safe
 * to run again: starting skips a process that runs, and the recipe's setup must be safe to run
 * twice (its lock in the VM only keeps two runs from overlapping).
 */
const NO_RETRY = Schedule.recurs(0);

/** A tunnel call or the connector's command that failed for a reason worth trying again. */
const RETRY_TUNNEL = {
  schedule: Schedule.spaced("2 seconds"),
  times: 3,
  while: ({ retryable }: { readonly retryable: boolean }) => retryable,
};

/** StartTunnel's bound: its calls and their retries, and the connector's two minutes. */
const START_TUNNEL_TIMEOUT_MINUTES = 15;

const FETCH_TIMEOUT = Duration.minutes(5);
const SETUP_TIMEOUT = Duration.minutes(SETUP_TIMEOUT_MINUTES);
const PROCESS_COMMAND_TIMEOUT = Duration.minutes(2);
/** Only names the creator in commits, so a lookup that hangs must not hold up the start. */
const GITHUB_PERSON_TIMEOUT = Duration.seconds(30);
/** Only saves a fetch, so a slow answer must not cost more than the fetch would. */
const GITHUB_HEAD_TIMEOUT = Duration.seconds(3);

/** How often a long wait of the app's job looks whether an operation moved the sandbox on. */
const MOVED_ON_POLLING = Duration.seconds(2);

/** What a command of the app's comes to once the sandbox moved on; its job then records nothing. */
const MOVED_ON = CommandResult.make({
  exitCode: 143,
  outputTail: "The sandbox was restarted, paused or deleted meanwhile.",
});

/** How long a started process must keep running before it counts as started. */
const START_GRACE_SECONDS = 5;
/** For the recipe's steps on a sandbox without a template: one command each. */
const REPOSITORY_STEP_TIMEOUT = Duration.minutes(30);

// Step names. They are journaled: renaming one breaks an operation in flight.

const WAIT_ACTIVITY_NAMES = {
  [ProviderSandboxStates.Running]: "WaitUntilRunning",
  [ProviderSandboxStates.Paused]: "WaitUntilPaused",
} as const;

const EVENT_WAIT_NAMES = {
  [ProviderSandboxStates.Running]: {
    before: "ReadBeforeAwaitingRunning",
    race: "AwaitRunning",
    after: "ReadAfterAwaitingRunning",
  },
  [ProviderSandboxStates.Paused]: {
    before: "ReadBeforeAwaitingPaused",
    race: "AwaitPaused",
    after: "ReadAfterAwaitingPaused",
  },
} as const;

const OUTCOME_ACTIVITY_NAMES = {
  [SandboxEvents.Provisioned]: "RecordProvisioned",
  [SandboxEvents.Succeeded]: "RecordSucceeded",
  [SandboxEvents.Failed]: "RecordFailed",
} as const;

/** The recipe's env without what names a service output or a variable: recipe steps never see those. */
const envWithoutStartReferences = (env: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(env)
      .filter(([, value]) => !namesStartReference(value))
      .map(([envName, value]) => [envName, expandEnvReferences(value, () => undefined, true)]),
  );

/**
 * The env values that name service outputs or the repository's variables, filled in; the secret
 * outputs they hold, to redact from what commands print; and the references that have no value (a
 * resource that isn't ready, an output its service doesn't have, a variable the repository lacks).
 */
export const startEnvOf = (
  env: Readonly<Record<string, string>>,
  serviceOutputs: ServiceOutputs,
  variablesEnv: Readonly<Record<string, string>>,
) => {
  const serviceEnv: Record<string, string> = {};
  const serviceSecrets: Array<Redacted.Redacted> = [];
  const unfilled: Array<string> = [];
  for (const [envName, value] of Object.entries(env)) {
    if (!namesStartReference(value)) continue;
    serviceEnv[envName] = expandEnvReferences(
      value,
      EnvReference.$match({
        ServiceOutput: ({ name, output }) => {
          const outputValue = serviceOutputs[name]?.[output];
          if (outputValue === undefined) {
            unfilled.push(`env.${envName}: \${services.${name}.${output}}`);
            return "";
          }
          if (typeof outputValue === "string") return outputValue;
          serviceSecrets.push(outputValue);
          return Redacted.value(outputValue);
        },
        Variable: ({ name }) => {
          const variableValue = variablesEnv[name];
          if (variableValue === undefined) {
            unfilled.push(`env.${envName}: \${variables.${name}}`);
            return "";
          }
          return variableValue;
        },
        Preview: () => undefined,
        Sandbox: () => undefined,
        Unknown: () => undefined,
      }),
      true,
    );
  }
  return { serviceEnv, serviceSecrets, unfilled };
};

// Errors.

/** What a health check found, recorded by the app's job. */
const checkedHealth = (
  applicationState: "healthy" | "failed" | "unverified",
  message: string | null,
) => ({ applicationState, message });

/** Preparing the app failed (a recipe step, the fetch, `setup`, a process); the sandbox records `failed` with why. */
export class PrepareFailed extends Schema.TaggedError<PrepareFailed>()("PrepareFailed", {
  message: Schema.String,
}) {}

const requireSuccess = (what: string) =>
  Effect.fnUntraced(function* (commandResult: CommandResult) {
    if (commandResult.exitCode === 0) return;
    return yield* new PrepareFailed({
      message: `${what} exited with ${commandResult.exitCode}.\n${commandResult.outputTail}`.trim(),
    });
  });

class StillTransitioning extends Schema.TaggedError<StillTransitioning>()("StillTransitioning", {
  providerSandboxState: ProviderSandboxState,
}) {}

/** Where a VM that ran out of time was, for the error: once destroyed, nobody can look. */
const startingWordsOf = (startingDetail: StartingDetail | null) => {
  if (startingDetail === null) return "";
  if (startingDetail.copiedPercent === null) return ` (${startingDetail.phase})`;
  return `, with ${startingDetail.copiedPercent}% of its files copied (${startingDetail.phase})`;
};

/** A newer reading without a percentage keeps the last one: the VM only didn't answer in time. */
const newerStartingDetail = (
  previous: StartingDetail | null,
  read: Option.Option<StartingDetail>,
): StartingDetail | null => {
  if (Option.isNone(read)) return previous;
  return {
    ...read.value,
    copiedPercent: read.value.copiedPercent ?? previous?.copiedPercent ?? null,
  };
};

/** A wait for a VM: how far its start is, everything it said so far, and when it last said something new. */
type TransitionWait = {
  readonly startingDetail: StartingDetail | null;
  readonly readings: ReadonlySet<string>;
  readonly progressedAt: number;
};

/**
 * Progress is a reading not seen before: a new phase counts, and a provider that goes back and
 * forth between two of them doesn't.
 */
const waitAfterReading = (
  transitionWait: TransitionWait,
  startingDetail: StartingDetail | null,
  now: number,
): TransitionWait => {
  if (startingDetail === null) return transitionWait;
  const { phase, copiedPercent, copiedFiles } = startingDetail;
  const reading = JSON.stringify([phase, copiedPercent, copiedFiles]);
  if (transitionWait.readings.has(reading)) return { ...transitionWait, startingDetail };
  return {
    startingDetail,
    readings: new Set([...transitionWait.readings, reading]),
    progressedAt: now,
  };
};

/** Why a wait that began at `startedAt` ends now, for its error; none while it may go on. */
const waitLimitOf = (startedAt: number, { progressedAt }: TransitionWait, now: number) => {
  if (now - startedAt >= Duration.toMillis(START_LIMIT)) {
    return `within ${Duration.toMinutes(START_LIMIT)} minutes`;
  }
  if (now - progressedAt >= Duration.toMillis(STALLED_AFTER)) {
    return `and made no progress for ${Duration.toMinutes(STALLED_AFTER)} minutes`;
  }
  return null;
};

const nonRetryableProviderError = (
  step: string,
  callFailure: CallFailure,
  message: string,
  providerId: ProviderId,
) =>
  new ProviderError({
    providerId,
    operation: step,
    failure: callFailure,
    retryable: false,
    message,
  });

/** Succeeds when the provider sandbox is in `waitTarget`; `StillTransitioning` while it can still get there. */
const checkReached = (waitTarget: WaitTarget, providerId: ProviderId) =>
  Effect.fnUntraced(function* (providerSandboxState: Option.Option<ProviderSandboxState>) {
    if (Option.isNone(providerSandboxState)) {
      return yield* nonRetryableProviderError(
        "WaitForProviderSandboxState",
        "not-found",
        "The provider sandbox is gone.",
        providerId,
      );
    }
    if (providerSandboxState.value === waitTarget) return providerSandboxState.value;
    if (providerSandboxState.value === ProviderSandboxStates.Failed) {
      return yield* nonRetryableProviderError(
        "WaitForProviderSandboxState",
        "rejected",
        "The provider says the provider sandbox failed.",
        providerId,
      );
    }
    return yield* new StillTransitioning({ providerSandboxState: providerSandboxState.value });
  });

/**
 * The `SandboxOperation` workflow's journaled steps: what each step does, its name, its retries
 * and its provider call. The workflow's body (`runSandboxOperation.ts`) only puts them in order.
 * `stepsFor` binds the steps that call the provider to one operation and its connection's
 * provider client.
 */
export class SandboxOperationSteps extends Context.Service<SandboxOperationSteps>()(
  "@sbx/server/sandbox/operation/SandboxOperationSteps",
  {
    make: Effect.gen(function* () {
      const sandboxStore = yield* SandboxStore;
      const connection = yield* Connection;
      const deadLetter = yield* DeadLetter;
      const serviceResourceStore = yield* ServiceResourceStore;
      const repositoryVariable = yield* RepositoryVariable;
      const githubApp = yield* GitHubApp;
      const github = yield* GitHub;
      const sandboxCredential = yield* SandboxCredential;
      const pullRequestReport = yield* PullRequestReport;
      const tunnel = yield* Tunnel;
      // Without its trailing slash: sbx-github adds the path.
      const apiUrl = (yield* ServerConfig).apiUrl.href.replace(/\/$/u, "");

      /**
       * What lets git in the VM read the repository as the App's installation. Called inside a
       * step, never journaled: it holds the token.
       */
      const sandboxRepositoryAccess = Effect.fnUntraced(function* (sandboxSetup: SandboxSetup) {
        const { repository } = sandboxSetup;
        if (repository === undefined) return ANONYMOUS_ACCESS;
        return repositoryAccessOf(repository, yield* githubApp.gitAccess(repository));
      });

      /** The operation in flight; none once it no longer owns the sandbox. */
      const readOperationInProgress = (sandboxId: SandboxId, operationId: OperationId) =>
        sandboxStore
          .readOperation(sandboxId, operationId)
          .pipe(asStep("ReadOperationInProgress", Schema.Option(OperationInProgress)));

      const readSandboxSetup = Effect.fnUntraced(function* (sandboxId: SandboxId) {
        const sandboxSetup = yield* sandboxStore
          .readSetup(sandboxId)
          .pipe(asStep("ReadSandboxSetup", Schema.Option(SandboxSetup)));
        if (Option.isNone(sandboxSetup)) {
          return yield* new PrepareFailed({
            message: "The sandbox's connection has no base image.",
          });
        }
        return sandboxSetup.value;
      });

      /** Tells a pull request how its sandbox is doing; nothing for a person's sandbox. */
      const reportPullRequest = (
        sandboxId: SandboxId,
        name: "ReportPullRequestStarted" | "ReportPullRequestDone" | "ReportPullRequestFailed",
      ) => pullRequestReport.reportSandbox(sandboxId).pipe(asStep(name, Schema.Void));

      /** Before a delete takes the row, so the report after it can name the pull request. */
      const readPullRequest = (sandboxId: SandboxId) =>
        pullRequestReport
          .readPullRequest(sandboxId)
          .pipe(asStep("ReadPullRequest", Schema.NullOr(ReportedPullRequest)));

      const reportPullRequestDeleted = (reportedPullRequest: ReportedPullRequest) =>
        pullRequestReport
          .reportDeleted(reportedPullRequest)
          .pipe(asStep("ReportPullRequestDeleted", Schema.Void));

      /**
       * A push that came while the operation ran recorded a newer head than the one it checked out:
       * the sandbox restarts on it now that the operation is done. A paused one moves when it resumes.
       */
      const followPullRequestHead = Effect.fnUntraced(
        function* (sandboxId: SandboxId, checkedOutHead: string) {
          const followedSandbox = yield* sandboxStore.findOne(sandboxId);
          const { pullRequestHead } = followedSandbox;
          if (pullRequestHead === null || pullRequestHead === checkedOutHead) return;
          yield* sandboxStore.applyAction({ sandboxId, action: "restart", actor: Actor.Job() });
        },
        (follow, sandboxId) =>
          follow.pipe(
            Effect.catchTags({
              SandboxNotFound: () => Effect.void,
              CommandNotAllowed: () => Effect.void,
              ObservationOutdated: Effect.die,
              RunningSandboxLimitReached: ({ message }) =>
                Effect.logInfo(
                  "The plan's running limit kept a sandbox on its pull request's old head",
                  {
                    sandboxId,
                    message,
                  },
                ),
            }),
            asStep("FollowPullRequestHead", Schema.Void),
          ),
      );

      /**
       * The running sandbox an app job starts the app in, read before each of its phases: none
       * once an operation moved it on from `revision`, and the job ends there.
       */
      const readApplicationInProgress = (sandboxId: SandboxId, revision: number, name: string) =>
        sandboxStore
          .readApplication(sandboxId, revision)
          .pipe(asStep(name, Schema.Option(ApplicationInProgress)));

      /**
       * A wait of the app's job that may last minutes, answering `whenMovedOn` once an operation
       * moved the sandbox on from `revision`: the next start's job waits in the same queue, and a
       * command a pause cut off may never answer. A failed read only means another look.
       */
      const untilMovedOn =
        <MovedOn>(sandboxId: SandboxId, revision: number, whenMovedOn: MovedOn) =>
        <A, E, R>(wait: Effect.Effect<A, E, R>) =>
          Effect.raceFirst(
            wait,
            Effect.sleep(MOVED_ON_POLLING).pipe(
              Effect.andThen(sandboxStore.readApplication(sandboxId, revision)),
              Effect.map(Option.isNone),
              Effect.catchCause(() => Effect.succeed(false)),
              Effect.repeat({ until: (movedOn) => movedOn }),
              Effect.as(whenMovedOn),
            ),
          );

      /** Tells whoever waits how far the app's job is, while `revision` is still the sandbox's. */
      const recordApplicationStartStep = (
        sandboxId: SandboxId,
        revision: number,
        startStep: StartStep,
      ) =>
        sandboxStore
          .recordStartStep(sandboxId, { revision }, startStep)
          .pipe(asStep(`RecordStartStep(${startStep})`, Schema.Void));

      const recordApplicationState = (
        sandboxId: SandboxId,
        checkedRevision: number,
        applicationState: "healthy" | "failed" | "unverified" | "unprepared",
        message: string | null,
      ) =>
        sandboxStore
          .observeApplication(sandboxId, checkedRevision, applicationState, message)
          .pipe(asStep("RecordApplicationState", Schema.Void));

      /** Writes an operation's outcome as one step, named for the outcome (`RecordSucceeded`). */
      const recordOutcome = (sandboxId: SandboxId, outcome: Outcome) =>
        sandboxStore
          .record(sandboxId, outcome)
          .pipe(asStep(OUTCOME_ACTIVITY_NAMES[outcome._tag], OutcomeRecording));

      /** What an earlier start began to make and a pause left running, for a resume to await. */
      const readServiceResourcesBeingMade = (sandboxId: SandboxId) =>
        serviceResourceStore
          .operationsMaking(sandboxId)
          .pipe(asStep("ReadServiceResourcesBeingMade", Schema.Array(ResourceOperation)));

      /** Until every resource the plan started is made or refused, or the sandbox moved on. */
      const awaitServiceResources = (
        sandboxId: SandboxId,
        revision: number,
        resourceOperations: ReadonlyArray<ResourceOperation>,
      ) =>
        serviceResourceStore
          .awaitOperations(resourceOperations)
          .pipe(
            untilMovedOn(sandboxId, revision, []),
            asStep("AwaitServiceResources", Schema.Array(AwaitedResource)),
          );

      /** Until every delete started is done: the sandbox's row can go only after its resources. */
      const awaitServiceResourcesDeleted = (resourceOperations: ReadonlyArray<ResourceOperation>) =>
        serviceResourceStore
          .awaitOperations(resourceOperations)
          .pipe(Effect.asVoid, asStep("AwaitServiceResourcesDeleted", Schema.Void));

      /** Bound to an operation in flight, or to a running sandbox's app job (`operation` none). */
      const stepsFor = Effect.fnUntraced(function* (
        sandboxId: SandboxId,
        operationId: OperationId,
        operationInProgress: Omit<OperationInProgress, "operation"> & {
          readonly operation: OperationInProgress["operation"] | null;
        },
      ) {
        const {
          operation,
          organizationId,
          connectionId,
          externalId: recordedExternalId,
          receivesEvents = false,
        } = operationInProgress;
        let clientLookup = connection.clientFor(connectionId);
        // A delete must finish once the connection's key is back, so a missing key fails its job (a
        // defect), which is parked as a dead letter to retry, where any other operation records
        // `failed`.
        if (operation === SandboxStates.Deleting) clientLookup = clientLookup.pipe(Effect.orDie);
        const providerClient = yield* clientLookup;
        const { providerId } = providerClient;

        /**
         * The env values that name service outputs, filled in once the resources are awaited, and
         * the secret outputs among them. Held in memory for the app's commands, so a password never
         * reaches the journal; every command's output is redacted of them.
         */
        let serviceEnv: Readonly<Record<string, string>> = {};
        let serviceSecrets: ReadonlyArray<Redacted.Redacted> = [];
        let variablesEnv: Readonly<Record<string, string>> = {};
        const useServiceEnv = (
          filledServiceEnv: Readonly<Record<string, string>>,
          filledServiceSecrets: ReadonlyArray<Redacted.Redacted>,
          repositoryVariables: {
            readonly env: Readonly<Record<string, string>>;
            readonly secrets: ReadonlyArray<Redacted.Redacted>;
          },
        ) => {
          serviceEnv = filledServiceEnv;
          variablesEnv = repositoryVariables.env;
          serviceSecrets = [...filledServiceSecrets, ...repositoryVariables.secrets];
        };

        const execInSandbox = (input: {
          readonly externalId: string;
          readonly command: string;
          readonly cwd: string;
          readonly env: Readonly<Record<string, CommandEnvValue>>;
          readonly timeout: Duration.Duration;
        }) => providerClient.exec({ ...input, secrets: serviceSecrets });

        /**
         * The setup as the app's commands see it: the repository's variables under the recipe's
         * env, since the branch's own recipe wins, and service outputs filled in.
         */
        const forApplication = (sandboxSetup: SandboxSetup): SandboxSetup => ({
          ...sandboxSetup,
          env: { ...variablesEnv, ...envWithoutStartReferences(sandboxSetup.env), ...serviceEnv },
        });

        /**
         * Brings the sandbox's resources in line with the recipe; the operations it lists are
         * started and awaited by the body.
         */
        const recordServiceResources = (sandboxSetup: SandboxSetup) =>
          serviceResourceStore
            .recordPlan(organizationId, sandboxId, sandboxSetup.services ?? [])
            .pipe(asStep("RecordServiceResources", RecordedPlan));

        /** Every resource of the sandbox, attached or detached, for the delete to remove. */
        const markServiceResourcesDeleting = () =>
          serviceResourceStore
            .markAllDeleting(sandboxId)
            .pipe(asStep("MarkServiceResourcesDeleting", Schema.Array(ResourceOperation)));

        /** Tells whoever waits how far the start is, while this operation is still the sandbox's. */
        const recordStartStep = (startStep: StartStep) =>
          sandboxStore
            .recordStartStep(sandboxId, { operationId }, startStep)
            .pipe(asStep(`RecordStartStep(${startStep})`, Schema.Void));

        /** Read for this operation only, never journaled. */
        const readServiceOutputs = () => serviceResourceStore.readOutputs(sandboxId);
        const readRepositoryVariables = () => repositoryVariable.envOf(sandboxId);

        const recordProvisioned = (externalId: string) =>
          recordOutcome(
            sandboxId,
            SandboxEvent[SandboxEvents.Provisioned]({ operationId, externalId }),
          );

        const recordSucceeded = () =>
          recordOutcome(sandboxId, SandboxEvent[SandboxEvents.Succeeded]({ operationId }));

        const recordWorkspaceReady = (applicationStart: ApplicationStart) =>
          sandboxStore
            .recordWorkspaceReady(sandboxId, operationId, applicationStart)
            .pipe(asStep("RecordWorkspaceReady", OutcomeRecording));

        /** A plain sandbox runs with nothing of sbx's to check, so it is up as soon as it runs. */
        const recordPlainReady = () =>
          sandboxStore
            .recordPlainReady(sandboxId, operationId)
            .pipe(asStep("RecordPlainReady", OutcomeRecording));

        /** `releasesProviderSandbox` when the VM is no longer the sandbox's (destroyed or parked). */
        const recordFailed = (failure: {
          readonly message: string;
          readonly releasesProviderSandbox: boolean;
        }) =>
          recordOutcome(sandboxId, SandboxEvent[SandboxEvents.Failed]({ operationId, ...failure }));

        const requireRecordedExternalId = Effect.fnUntraced(function* () {
          if (recordedExternalId === null) {
            return yield* nonRetryableProviderError(
              operation ?? "SandboxApplication",
              "not-found",
              "The sandbox has no provider sandbox.",
              providerId,
            );
          }
          return recordedExternalId;
        });

        const updateEnvironment = Effect.fnUntraced(function* () {
          return yield* nonRetryableProviderError(
            "UpdateEnvironment",
            "unsupported",
            "Updating a sandbox's environment isn't built yet.",
            providerId,
          );
        });

        const readProviderSandboxState = (externalId: string) =>
          providerClient
            .state(externalId)
            .pipe(asProviderStep("ReadProviderSandboxState", Schema.Option(ProviderSandboxState)));

        const stillTransitioningAtLimit = (
          waitTarget: WaitTarget,
          waitLimit: string,
          providerSandboxState: ProviderSandboxState,
          startingDetail: StartingDetail | null,
        ) =>
          nonRetryableProviderError(
            "WaitForProviderSandboxState",
            "timeout",
            `The provider sandbox didn't become ${waitTarget} ${waitLimit}; it is still ${providerSandboxState}${startingWordsOf(startingDetail)}.`,
            providerId,
          );

        /**
         * Reads how far the VM's start is, and records it for whoever waits. A read that fails is
         * left out: it never fails the start, and counts as no progress.
         */
        const followStart = Effect.fnUntraced(function* (
          waitTarget: WaitTarget,
          externalId: string,
          previous: StartingDetail | null,
        ) {
          if (waitTarget !== ProviderSandboxStates.Running) return previous;
          if (providerClient.startingDetail === undefined) return previous;
          const startingDetail = newerStartingDetail(
            previous,
            yield* providerClient
              .startingDetail(externalId)
              .pipe(Effect.catchTag("ProviderError", () => Effect.succeedNone)),
          );
          const copiedPercent = startingDetail?.copiedPercent ?? null;
          if (
            startingDetail !== null &&
            (startingDetail.phase !== previous?.phase || copiedPercent !== previous.copiedPercent)
          ) {
            yield* Effect.logInfo("A VM's start moved on", {
              sandboxId,
              externalId,
              ...startingDetail,
            });
          }
          if (copiedPercent !== null && copiedPercent !== previous?.copiedPercent) {
            yield* sandboxStore
              .recordCopiedPercent(sandboxId, { operationId }, copiedPercent)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("How far a start is wasn't recorded", { sandboxId, cause }),
                ),
              );
          }
          return startingDetail;
        });

        /** Gone or `failed` fails at once; `starting` or `pausing` is read again until `waitLimitOf`. */
        const pollForProviderSandboxState = Effect.fnUntraced(function* (
          waitTarget: WaitTarget,
          externalId: string,
        ) {
          // Outside the step, so its retries share one limit and stay within the step's timeout.
          const startedAt = yield* Clock.currentTimeMillis;
          const transitionWait = yield* Ref.make<TransitionWait>({
            startingDetail: null,
            readings: new Set(),
            progressedAt: startedAt,
          });
          const following = Effect.gen(function* () {
            const { startingDetail } = yield* Ref.get(transitionWait);
            const newer = yield* followStart(waitTarget, externalId, startingDetail);
            const now = yield* Clock.currentTimeMillis;
            yield* Ref.update(transitionWait, (latest) => waitAfterReading(latest, newer, now));
          }).pipe(Effect.delay(STARTING_DETAIL_INTERVAL), Effect.forever);
          const checkState = providerClient.state(externalId).pipe(
            Effect.flatMap(checkReached(waitTarget, providerId)),
            Effect.catchTag(
              "StillTransitioning",
              Effect.fnUntraced(function* (stillTransitioning) {
                const latest = yield* Ref.get(transitionWait);
                const now = yield* Clock.currentTimeMillis;
                const waitLimit = waitLimitOf(startedAt, latest, now);
                if (waitLimit === null) return yield* stillTransitioning;
                return yield* stillTransitioningAtLimit(
                  waitTarget,
                  waitLimit,
                  stillTransitioning.providerSandboxState,
                  latest.startingDetail,
                );
              }),
            ),
          );
          const polling = Effect.gen(function* () {
            // A retry follows a provider that couldn't be asked, which says nothing of the VM.
            const progressedAt = yield* Clock.currentTimeMillis;
            yield* Ref.update(transitionWait, (latest) => ({ ...latest, progressedAt }));
            return yield* checkState.pipe(
              Effect.retry({
                schedule: TRANSITION_POLLING,
                while: Schema.is(StillTransitioning),
              }),
              // Only its type: the retry above goes on until another failure.
              Effect.catchTag("StillTransitioning", Effect.die),
            );
          });
          return yield* Effect.raceFirst(polling, following).pipe(
            asProviderStep(WAIT_ACTIVITY_NAMES[waitTarget], ProviderSandboxState),
          );
        });

        /**
         * Waits for the provider's event instead of polling (a connection with a webhook):
         *
         * 1. One read first: the VM may already be there, or the event came before this wait began.
         * 2. Otherwise a wait for the Workflow event the observer sends when an event shows the VM
         *    there (or failed, or gone), for up to `EVENT_WAIT_TIME`. The instance hibernates while
         *    it waits and wakes on whichever comes first.
         * 3. After it (nothing yet, or an event lost), a read of the state and of how far the start
         *    is, then the next wait, until `waitLimitOf` ends them, as it ends polling. The waits
         *    are its clock: a replay counts them again, where the time of day would have moved on.
         */
        const awaitProviderSandboxState = Effect.fnUntraced(function* (
          waitTarget: WaitTarget,
          externalId: string,
        ) {
          const names = EVENT_WAIT_NAMES[waitTarget];
          const reached = checkReached(waitTarget, providerId);
          const stateBeforeWaiting = yield* providerClient
            .state(externalId)
            .pipe(asProviderStep(names.before, Schema.Option(ProviderSandboxState)));
          const alreadyReached = yield* reached(stateBeforeWaiting).pipe(Effect.result);
          if (Result.isSuccess(alreadyReached)) return alreadyReached.success;
          if (!Schema.is(StillTransitioning)(alreadyReached.failure))
            return yield* alreadyReached.failure;
          let { providerSandboxState } = alreadyReached.failure;
          let transitionWait: TransitionWait = {
            startingDetail: null,
            readings: new Set(),
            progressedAt: 0,
          };
          let waits = 0;
          while (true) {
            // The first wait's steps have no number.
            let wait = "";
            if (waits > 0) wait = String(waits + 1);
            const startingDetail = yield* followStart(
              waitTarget,
              externalId,
              transitionWait.startingDetail,
            ).pipe(asStep(`FollowStart${wait}`, Schema.NullOr(StartingDetail)));
            const waited = waits * Duration.toMillis(EVENT_WAIT_TIME);
            transitionWait = waitAfterReading(transitionWait, startingDetail, waited);
            const waitLimit = waitLimitOf(0, transitionWait, waited);
            if (waitLimit !== null) {
              return yield* stillTransitioningAtLimit(
                waitTarget,
                waitLimit,
                providerSandboxState,
                startingDetail,
              );
            }
            const event = yield* waitForProvider(
              `${names.race}${wait}`,
              { operationId, waitTarget, externalId },
              EVENT_WAIT_TIME,
            );
            let observed: Option.Option<ProviderSandboxState>;
            if (Option.isSome(event)) {
              observed = Option.filter(
                Option.some(event.value),
                (observation): observation is ProviderSandboxState =>
                  observation !== ProviderSandboxObservations.Gone,
              );
            } else {
              observed = yield* providerClient
                .state(externalId)
                .pipe(asProviderStep(`${names.after}${wait}`, Schema.Option(ProviderSandboxState)));
            }
            const reachedNow = yield* reached(observed).pipe(Effect.result);
            if (Result.isSuccess(reachedNow)) return reachedNow.success;
            if (!Schema.is(StillTransitioning)(reachedNow.failure))
              return yield* reachedNow.failure;
            providerSandboxState = reachedNow.failure.providerSandboxState;
            waits += 1;
          }
        });

        /** With a webhook the operation waits for its event; without one it polls the VM. */
        const waitForProviderSandboxState = (waitTarget: WaitTarget, externalId: string) => {
          if (receivesEvents) return awaitProviderSandboxState(waitTarget, externalId);
          return pollForProviderSandboxState(waitTarget, externalId);
        };

        const pauseProviderSandbox = (externalId: string) =>
          providerClient
            .pause(externalId)
            .pipe(asProviderStep("PauseProviderSandbox", Schema.Void));

        /**
         * Before a pause, whatever asked for it: a coding agent's runner stops first, so a resume
         * never brings back one whose token expired; the vendor's next spawn starts it again. A VM
         * that can't be reached pauses all the same.
         */
        const stopRunner = Effect.fnUntraced(
          function* (externalId: string) {
            if (!(yield* sandboxStore.hasRunner(sandboxId))) return;
            const commandResult = yield* execInSandbox({
              externalId,
              command: stopRunnerScript,
              cwd: SANDBOX_HOME,
              env: {},
              timeout: PROCESS_COMMAND_TIMEOUT,
            });
            if (commandResult.exitCode !== 0) {
              yield* Effect.logWarning("Stopping the runner failed", {
                sandboxId,
                exitCode: commandResult.exitCode,
                outputTail: commandResult.outputTail,
              });
            }
          },
          asProviderStep("StopRunner", Schema.Void),
          Effect.catchTag("ProviderError", (providerError) =>
            Effect.logWarning("The runner couldn't be stopped before the pause", {
              sandboxId,
              reason: providerError.message,
            }),
          ),
        );

        /**
         * Before a restart or a pause: the app's setup still running, from the app job of an earlier
         * start, stops with everything it started, so two never run at once and no pause keeps one
         * halfway. Its job then finds the sandbox moved on and ends. A VM that can't be reached is
         * left to the operation's own steps.
         */
        const stopSetup = (externalId: string) =>
          execInSandbox({
            externalId,
            command: stopSetupScript,
            cwd: SANDBOX_HOME,
            env: {},
            timeout: PROCESS_COMMAND_TIMEOUT,
          }).pipe(
            asProviderStep("StopSetup", CommandResult),
            Effect.flatMap((commandResult) => {
              if (commandResult.exitCode === 0) return Effect.void;
              return Effect.logWarning("Stopping the app's setup failed", {
                sandboxId,
                exitCode: commandResult.exitCode,
                outputTail: commandResult.outputTail,
              });
            }),
            Effect.catchTag("ProviderError", (providerError) =>
              Effect.logWarning("The app's setup couldn't be stopped", {
                sandboxId,
                reason: providerError.message,
              }),
            ),
          );

        /**
         * The VM it runs on afterwards: the same one, or a new one where the provider restores a
         * pause. Passes the operation id, so a retried resume finds the VM the first one started.
         */
        const resumeProviderSandbox = (externalId: string) =>
          providerClient
            .resume({ externalId, operationId })
            .pipe(asProviderStep("ResumeProviderSandbox", Schema.String));

        /** Passes the operation id, so a provider that creates once per key creates once. */
        const createProviderSandbox = (sandboxSetup: SandboxSetup) =>
          providerClient
            .create({ sandboxId, operationId, image: sandboxSetup.image, size: sandboxSetup.size })
            .pipe(asProviderStep("CreateProviderSandbox", Schema.String));

        const runInSandbox = (
          name: string,
          input: {
            readonly externalId: string;
            readonly sandboxSetup: SandboxSetup;
            readonly command: string;
            /** A script's own inputs, after the recipe's env so it can't replace them. */
            readonly env?: Readonly<Record<string, CommandEnvValue>>;
            readonly timeout: Duration.Duration;
            readonly retry?: Schedule.Schedule<unknown, ProviderError>;
            /** For the app's long commands: ends the wait once the sandbox moved on from it. */
            readonly untilMovedOnFrom?: number;
          },
        ) => {
          const command = execInSandbox({
            externalId: input.externalId,
            command: input.command,
            cwd: input.sandboxSetup.checkout.path,
            env: { ...forApplication(input.sandboxSetup).env, ...input.env },
            timeout: input.timeout,
          });
          const inStep = asProviderStep(name, CommandResult, input.retry);
          if (input.untilMovedOnFrom === undefined) return inStep(command);
          return inStep(command.pipe(untilMovedOn(sandboxId, input.untilMovedOnFrom, MOVED_ON)));
        };

        /**
         * Image steps run in the VM as a build runs them; each is safe to run again. Only the
         * repository's steps clone it, so only they read it as the App.
         */
        const runImageSteps = Effect.fnUntraced(function* (
          name: "RunRepositorySteps" | "RunRecipeSteps",
          externalId: string,
          sandboxSetup: SandboxSetup,
          imageSteps: ReadonlyArray<ImageStep>,
        ) {
          const failedStep = yield* Effect.gen(function* () {
            let repositoryAccess = ANONYMOUS_ACCESS;
            if (name === "RunRepositorySteps") {
              repositoryAccess = yield* sandboxRepositoryAccess(sandboxSetup);
            }
            // What the steps printed, so a failure says why.
            let outputTail = refusalNoteOf(repositoryAccess);
            return yield* replayImageSteps(
              imageSteps,
              (command, cwd) =>
                execInSandbox({
                  externalId,
                  command,
                  // Before a WORKDIR, a step runs in the sandbox user's home.
                  cwd: cwd ?? SANDBOX_HOME,
                  env: {
                    ...envWithoutStartReferences(sandboxSetup.env),
                    ...gitAuthorizationEnvOf(repositoryAccess.authorization),
                  },
                  timeout: REPOSITORY_STEP_TIMEOUT,
                }),
              (text) =>
                Effect.sync(() => {
                  outputTail = outputTailOf(outputTail + text);
                }),
            ).pipe(Effect.map(Option.map((failure) => `${failure}\n${outputTail}`.trim())));
          }).pipe(asProviderStep(name, Schema.Option(Schema.String), NO_RETRY));
          if (Option.isSome(failedStep)) {
            return yield* new PrepareFailed({ message: failedStep.value });
          }
        });

        /**
         * What the app was started with: the recipe the VM is prepared for, setup and the env.
         * Processes a pause kept are current only when all of it is the same. Never journaled: the
         * env's secrets are in it.
         */
        const startFingerprintOf = (sandboxSetup: SandboxSetup) =>
          fingerprintOf([
            sandboxSetup.recipeFingerprint,
            sandboxSetup.setup,
            Object.entries(forApplication(sandboxSetup).env).toSorted(([name], [otherName]) =>
              name.localeCompare(otherName),
            ),
          ]);

        /**
         * Whether the processes a pause kept were started with the setup and env the recipe has now;
         * not in a VM started before this was kept.
         */
        const readProcessesCurrent = (externalId: string, sandboxSetup: SandboxSetup) =>
          runInSandbox("ReadProcessesCurrent", {
            externalId,
            sandboxSetup,
            command: readProcessesCurrentScript,
            env: { SBX_START_FINGERPRINT: startFingerprintOf(sandboxSetup) },
            timeout: PROCESS_COMMAND_TIMEOUT,
          }).pipe(Effect.map(({ exitCode }) => exitCode === 0));

        const startProcesses = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          if (sandboxSetup.processes.length === 0) return;
          yield* runInSandbox("StartProcesses", {
            externalId,
            sandboxSetup,
            command: startProcessesScript,
            env: {
              SBX_PROCESS_COMPOSE_CONFIG: processComposeConfigOf(forApplication(sandboxSetup)),
              SBX_START_GRACE_SECONDS: String(START_GRACE_SECONDS),
              SBX_START_FINGERPRINT: startFingerprintOf(sandboxSetup),
              SBX_PROBE_PROCESS: PROBE_PROCESS,
              SBX_GUARD_TOKEN: sandboxCredential.guardTokenOf(sandboxId),
            },
            timeout: PROCESS_COMMAND_TIMEOUT,
            retry: NO_RETRY,
          }).pipe(Effect.flatMap(requireSuccess("Starting the processes")));
        });

        /** The fingerprint of the recipe the VM was prepared for; none when it never finished. */
        const readPreparedRecipe = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          const preparedResult = yield* runInSandbox("ReadPrepared", {
            externalId,
            sandboxSetup,
            command: readPreparedScript,
            timeout: PROCESS_COMMAND_TIMEOUT,
          });
          if (preparedResult.exitCode !== 0) return Option.none<string>();
          return Option.some(preparedResult.outputTail.trim());
        });

        const runRepositorySteps = (externalId: string, sandboxSetup: SandboxSetup) =>
          runImageSteps(
            "RunRepositorySteps",
            externalId,
            sandboxSetup,
            sandboxSetup.repositorySteps,
          );

        /**
         * The default branch's newest commit, asked of GitHub: one sbx recorded may have missed a push.
         * None when the checkout is fetched anyway: another branch, a pull request, no template, or
         * GitHub didn't answer.
         */
        const readNewestCommit = Effect.fnUntraced(function* (sandboxSetup: SandboxSetup) {
          const { repository, checkout, fromTemplate } = sandboxSetup;
          const pullRequest = sandboxSetup.pullRequest ?? null;
          if (
            repository === undefined ||
            !fromTemplate ||
            pullRequest !== null ||
            checkout.branch !== checkout.defaultBranch
          ) {
            return null;
          }
          return yield* githubApp.branchHead(repository, checkout.branch).pipe(
            Effect.timeoutOrElse({
              duration: GITHUB_HEAD_TIMEOUT,
              orElse: () => Effect.succeed(null),
            }),
            Effect.catchTag("GitHubError", (error) =>
              Effect.logWarning("Reading the newest commit failed; the sandbox fetches", {
                sandboxId,
                message: error.message,
              }).pipe(Effect.as(null)),
            ),
            asStep("ReadNewestCommit", Schema.NullOr(Schema.String)),
          );
        });

        /** git in the checkout, reading the repository as the App where it can. */
        const gitInCheckout = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          command: string,
        ) {
          const repositoryAccess = yield* sandboxRepositoryAccess(sandboxSetup);
          const gitResult = yield* execInSandbox({
            externalId,
            command,
            cwd: sandboxSetup.checkout.path,
            env: {
              ...forApplication(sandboxSetup).env,
              ...gitAuthorizationEnvOf(repositoryAccess.authorization),
            },
            timeout: FETCH_TIMEOUT,
          });
          if (gitResult.exitCode === 0) return gitResult;
          return {
            ...gitResult,
            outputTail: refusalNoteOf(repositoryAccess) + gitResult.outputTail,
          };
        });

        /** A template's checkout is as old as the template, so it is brought up to the branch. */
        const fetchBranch = (
          externalId: string,
          sandboxSetup: SandboxSetup,
          newestCommit: string | null,
        ) => {
          const { branch, defaultBranch } = sandboxSetup.checkout;
          let command = afterParallelFileCheck(
            checkoutBranchCommandOf(branch, defaultBranch ?? branch, null),
          );
          if (newestCommit !== null) command = fetchUnlessAtCommand(newestCommit, command);
          return gitInCheckout(externalId, sandboxSetup, command).pipe(
            asProviderStep("FetchBranch", CommandResult),
            Effect.flatMap(requireSuccess(`Fetching ${branch}`)),
          );
        };

        /**
         * A pull request's sandbox runs its head as sbx last heard it, fetched by its id. True when
         * the checkout moved, false when it was there already or the sandbox is a person's.
         */
        const checkOutPullRequestHead = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          const pullRequest = sandboxSetup.pullRequest ?? null;
          if (pullRequest === null) return false;
          const checkoutHead = yield* runInSandbox("ReadCheckoutHead", {
            externalId,
            sandboxSetup,
            command: "git rev-parse HEAD",
            timeout: PROCESS_COMMAND_TIMEOUT,
          });
          if (checkoutHead.exitCode === 0 && checkoutHead.outputTail.trim() === pullRequest.head) {
            return false;
          }
          yield* gitInCheckout(
            externalId,
            sandboxSetup,
            checkoutCommitCommandOf(sandboxSetup.checkout.branch, pullRequest.head),
          ).pipe(
            asProviderStep("CheckOutPullRequestHead", CommandResult),
            Effect.flatMap(
              requireSuccess(
                `Checking out the pull request's head ${pullRequest.head.slice(0, 7)}`,
              ),
            ),
          );
          return true;
        });

        const markPrepared = (externalId: string, sandboxSetup: SandboxSetup) =>
          runInSandbox("MarkPrepared", {
            externalId,
            sandboxSetup,
            command: markPreparedScript,
            env: { SBX_RECIPE_FINGERPRINT: sandboxSetup.recipeFingerprint },
            timeout: PROCESS_COMMAND_TIMEOUT,
          }).pipe(Effect.flatMap(requireSuccess("Marking the sandbox prepared")));

        /**
         * Gets a kept VM to the recipe as it is now. One whose preparation never finished runs every
         * step again, since it may have started from the base image even if a template is there now;
         * one prepared for an older recipe runs the recipe's steps again in its checkout, which may
         * hold work; one prepared for this recipe is left as it is.
         */
        const prepareCheckout = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          const preparedRecipe = yield* readPreparedRecipe(externalId, sandboxSetup);
          if (
            Option.isSome(preparedRecipe) &&
            preparedRecipe.value === sandboxSetup.recipeFingerprint
          ) {
            return;
          }
          if (Option.isNone(preparedRecipe)) {
            yield* runRepositorySteps(externalId, sandboxSetup);
          } else {
            yield* runImageSteps(
              "RunRecipeSteps",
              externalId,
              sandboxSetup,
              sandboxSetup.recipeStepsInCheckout,
            );
          }
          yield* markPrepared(externalId, sandboxSetup);
        });

        /** In the home, as a kept VM whose preparation never finished may have no checkout. */
        const stopProcesses = (externalId: string) =>
          execInSandbox({
            externalId,
            command: stopProcessesScript,
            cwd: SANDBOX_HOME,
            env: {},
            timeout: PROCESS_COMMAND_TIMEOUT,
          }).pipe(
            asProviderStep("StopProcesses", CommandResult),
            Effect.flatMap(requireSuccess("Stopping the processes")),
          );

        /** Before setup, so a name dropped since the last start is gone before anything reads it. */
        const writeApplicationEnv = (externalId: string, sandboxSetup: SandboxSetup) =>
          execInSandbox({
            externalId,
            command: writeApplicationEnvScript,
            cwd: SANDBOX_HOME,
            env: {
              SBX_APPLICATION_ENV: Redacted.make(
                Object.entries(forApplication(sandboxSetup).env)
                  .map(([name, value]) => `export ${name}=${shellQuote(value)}\n`)
                  .join(""),
              ),
              SBX_ENV_FILE: APPLICATION_ENV_FILE,
              SBX_ENV_HOOK: APPLICATION_ENV_HOOK,
            },
            timeout: PROCESS_COMMAND_TIMEOUT,
          }).pipe(
            asProviderStep("WriteApplicationEnv", CommandResult),
            Effect.flatMap(requireSuccess("Writing the app's env")),
          );

        const runSetup = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          revision: number,
        ) {
          if (sandboxSetup.setup === null) return;
          yield* runInSandbox("RunSetup", {
            externalId,
            sandboxSetup,
            command: setupScript,
            env: {
              SBX_SETUP_COMMAND: sandboxSetup.setup,
              SBX_SETUP_TIMEOUT_SECONDS: String(Duration.toSeconds(SETUP_TIMEOUT)),
            },
            // A minute more than setup's own deadline, so the script can say it ran out.
            timeout: Duration.sum(SETUP_TIMEOUT, Duration.minutes(1)),
            retry: NO_RETRY,
            untilMovedOnFrom: revision,
          }).pipe(Effect.flatMap(requireSuccess("Setup")));
        });

        /**
         * After a resume: the workspace gets the recipe changed while it was paused, as a restart
         * that keeps the VM would. A VM that kept its memory still runs the processes, one that
         * booted again runs nothing; what the app job needs of that comes back with it.
         */
        const resumeWorkspace = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          yield* startSsh(externalId);
          yield* writeGitHubAccess(externalId, sandboxSetup);
          const processesRunning = yield* runInSandbox("ReadProcessesRunning", {
            externalId,
            sandboxSetup,
            command: readProcessesRunningScript,
            timeout: PROCESS_COMMAND_TIMEOUT,
          });
          yield* prepareCheckout(externalId, sandboxSetup);
          // A pull request pushed to while its sandbox was paused moves now, and sets up again.
          const movedHead = yield* checkOutPullRequestHead(externalId, sandboxSetup);
          return { booted: processesRunning.exitCode !== 0, movedHead };
        });

        /**
         * The app in a ready workspace, once its resources are awaited. With `runsSetup` the
         * processes stop, setup runs and they start again; without it, those a pause kept are
         * brought in line with the recipe in place. Ends early once the sandbox moved on from
         * `revision`, so an outdated start never brings its processes up after a newer one began.
         */
        const startApplication = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          revision: number,
          runsSetup: boolean,
        ) {
          if (runsSetup) yield* recordApplicationStartStep(sandboxId, revision, "setup");
          yield* startTunnel(externalId, sandboxSetup);
          yield* writeApplicationEnv(externalId, sandboxSetup);
          if (runsSetup) {
            const beforeSetup = yield* readApplicationInProgress(
              sandboxId,
              revision,
              "ReadBeforeSetup",
            );
            if (Option.isNone(beforeSetup)) return;
            yield* stopProcesses(externalId);
            yield* runSetup(externalId, sandboxSetup, revision);
          }
          const beforeProcesses = yield* readApplicationInProgress(
            sandboxId,
            revision,
            "ReadBeforeStartingProcesses",
          );
          if (Option.isNone(beforeProcesses)) return;
          yield* recordApplicationStartStep(sandboxId, revision, "app");
          yield* startProcesses(externalId, sandboxSetup);
        });

        /**
         * The way people get in: sshd and websocat, started before anything of the app's, so a
         * sandbox whose app failed can still be got into. In the home, as a new VM may have no
         * checkout yet.
         */
        const startSsh = (externalId: string) =>
          providerClient
            .exec({
              externalId,
              command: startSshScript,
              cwd: SANDBOX_HOME,
              env: {
                SBX_SSHD_PORT: String(SSHD_PORT),
                SBX_WEBSOCAT_PORT: String(WEBSOCAT_PORT),
                SBX_PROCESS_API_PORT: String(PROCESS_API_PORT),
                SBX_SSH_USER: LOGIN_USERS[providerClient.providerId],
                SBX_SSH_HOME: SANDBOX_HOME,
                SBX_GUARD_TOKEN: sandboxCredential.guardTokenOf(sandboxId),
              },
              timeout: PROCESS_COMMAND_TIMEOUT,
            })
            .pipe(
              asProviderStep("StartSsh", CommandResult),
              Effect.flatMap(requireSuccess("Starting SSH")),
            );

        /**
         * The tunnel previews reach the app's ports through, and its connector in the VM, the token
         * only in the script's env. Previews use it once the connector registered; a tunnel that
         * doesn't come up is closed again, and its previews stay on the provider. In the app's job,
         * so no operation waits on Cloudflare.
         */
        const startTunnel = Effect.fnUntraced(
          function* (externalId: string, sandboxSetup: SandboxSetup) {
            const connectorToken = yield* tunnel
              .open({
                sandboxId,
                organizationId,
                ports: sandboxSetup.processes.flatMap(({ ports }) =>
                  ports
                    .filter(
                      ({ preview, port }) =>
                        preview && !providerClient.reservedPorts.includes(port),
                    )
                    .map(({ port }) => port),
                ),
              })
              .pipe(Effect.retry(RETRY_TUNNEL));
            if (Option.isNone(connectorToken)) return;
            const commandResult = yield* providerClient
              .exec({
                externalId,
                command: startTunnelScript,
                cwd: SANDBOX_HOME,
                env: {
                  TUNNEL_TOKEN: connectorToken.value,
                  SBX_CLOUDFLARED_VERSION: CLOUDFLARED_VERSION,
                  SBX_CLOUDFLARED_SHA256_AMD64: CLOUDFLARED_SHA256.amd64,
                  SBX_CLOUDFLARED_SHA256_ARM64: CLOUDFLARED_SHA256.arm64,
                },
                timeout: PROCESS_COMMAND_TIMEOUT,
              })
              .pipe(Effect.retry(RETRY_TUNNEL));
            if (commandResult.exitCode === 0) return yield* tunnel.markConnected(sandboxId);
            yield* Effect.logWarning("The tunnel's connector didn't start", {
              sandboxId,
              outputTail: commandResult.outputTail,
            });
            yield* tunnel.close(sandboxId);
          },
          Effect.catch((error) =>
            Effect.logWarning("The sandbox's tunnel didn't open; previews use the provider", {
              sandboxId,
              error,
            }),
          ),
          asStep("StartTunnel", Schema.Void, START_TUNNEL_TIMEOUT_MINUTES),
        );

        /**
         * Lets git and gh in the VM ask sbx what to act with on GitHub, and names the sandbox's
         * creator in commits. Written whenever the VM starts the app, so no image holds the
         * credential and a VM gets the helper as it is now.
         */
        const writeGitHubAccess = Effect.fnUntraced(
          function* (externalId: string, sandboxSetup: SandboxSetup) {
            let gitIdentity = {};
            const creatorUserId = sandboxSetup.createdByUserId ?? null;
            if (creatorUserId !== null) {
              const person = yield* github.sandboxPerson(creatorUserId).pipe(
                Effect.timeoutOrElse({
                  duration: GITHUB_PERSON_TIMEOUT,
                  orElse: () =>
                    Effect.logWarning("GitHub's person didn't answer; commits go without a name", {
                      sandboxId,
                    }).pipe(Effect.as(null)),
                }),
              );
              if (person !== null) {
                gitIdentity = { SBX_GIT_USER_NAME: person.name, SBX_GIT_USER_EMAIL: person.email };
              }
            }
            return yield* execInSandbox({
              externalId,
              command: writeGitHubAccessScript,
              cwd: SANDBOX_HOME,
              env: {
                SBX_API_URL: apiUrl,
                SBX_SANDBOX_CREDENTIAL: sandboxCredential.credentialOf(sandboxId, operationId),
                SBX_GITHUB_HELPER: sbxGitHubScript,
                ...gitIdentity,
              },
              timeout: PROCESS_COMMAND_TIMEOUT,
            });
          },
          asProviderStep("WriteGitHubAccess", CommandResult),
          Effect.flatMap(requireSuccess("Letting git and gh reach GitHub")),
        );

        const letPeopleIn = (externalId: string, sandboxSetup: SandboxSetup) =>
          startSsh(externalId).pipe(Effect.andThen(writeGitHubAccess(externalId, sandboxSetup)));

        /**
         * What an agent works in, in a new VM: a way in, git's access to GitHub and the checkout as a
         * template holds it. A template's checkout catches up while sshd starts, as it leaves nothing
         * running for the idle probe to miss; the recipe's steps may, so they come after sshd.
         */
        const prepareNewWorkspace = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          newestCommit: string | null,
        ) {
          if (sandboxSetup.fromTemplate) {
            yield* recordStartStep("repository");
            const [, branchFetch] = yield* Effect.all(
              [
                letPeopleIn(externalId, sandboxSetup),
                // As a result, so a fetch that fails doesn't interrupt sshd: people still get in.
                fetchBranch(externalId, sandboxSetup, newestCommit).pipe(Effect.result),
              ],
              { concurrency: "unbounded" },
            );
            yield* Effect.fromResult(branchFetch);
          } else {
            yield* letPeopleIn(externalId, sandboxSetup);
            yield* recordStartStep("repository");
            yield* runRepositorySteps(externalId, sandboxSetup);
          }
          yield* markPrepared(externalId, sandboxSetup);
          yield* checkOutPullRequestHead(externalId, sandboxSetup);
        });

        /**
         * The same in a kept VM. sshd comes first, since the idle probe counts only what started
         * after it.
         */
        const prepareWorkspace = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
        ) {
          yield* letPeopleIn(externalId, sandboxSetup);
          // Now, not in the app's job: a restart that is done never leaves the old app running.
          yield* stopProcesses(externalId);
          yield* recordStartStep("repository");
          yield* prepareCheckout(externalId, sandboxSetup);
          yield* checkOutPullRequestHead(externalId, sandboxSetup);
        });

        /**
         * Why the workspace couldn't be prepared, kept on the sandbox as `unprepared`; one that
         * moved on since ignores it.
         */
        const recordWorkspaceUnprepared = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          message: string,
        ) {
          const checkedRevision = yield* sandboxStore
            .readRevision(sandboxId)
            .pipe(asStep("ReadRevisionBeforeApplicationFailure", Schema.NullOr(Schema.Int)));
          if (checkedRevision === null) return;
          yield* recordApplicationState(sandboxId, checkedRevision, "unprepared", message);
          yield* writeApplicationState(externalId, sandboxSetup, {
            name: "WriteApplicationState(unprepared, done)",
            revision: checkedRevision,
            applicationState: "unprepared",
            phase: null,
            detail: message,
            runsSetup: false,
          });
        });

        /** Whether every process's ports answer within the recipe's timeout; unverified without any. */
        const checkHealth = Effect.fnUntraced(function* (
          externalId: string,
          sandboxSetup: SandboxSetup,
          revision: number,
        ) {
          const healthCheck = healthCheckOf(sandboxSetup.processes);
          if (healthCheck === null) return checkedHealth("unverified", null);
          const healthResult = yield* runInSandbox("CheckHealth", {
            externalId,
            sandboxSetup,
            command: checkHealthScript,
            env: {
              SBX_HEALTH_TIMEOUT_SECONDS: String(sandboxSetup.healthTimeoutSeconds),
              SBX_HEALTH_CHECK: healthCheck.script,
              SBX_PROBE_PROCESS: PROBE_PROCESS,
            },
            timeout: Duration.seconds(sandboxSetup.healthTimeoutSeconds + 60),
            retry: NO_RETRY,
            untilMovedOnFrom: revision,
          }).pipe(Effect.result);
          if (Result.isFailure(healthResult)) {
            return checkedHealth("failed", healthResult.failure.message);
          }
          if (healthResult.success.exitCode === 0) return checkedHealth("healthy", null);
          return checkedHealth("failed", healthResult.success.outputTail);
        });

        /**
         * Tells the VM what sbx did with its app (`applicationBriefingOf`), for sbx-app and the
         * shells' notice. The app doesn't depend on it, so a VM that can't be told is only logged.
         */
        const writeApplicationState = Effect.fnUntraced(
          function* (
            externalId: string,
            sandboxSetup: SandboxSetup,
            briefed: {
              readonly name: string;
              readonly revision: number;
              readonly applicationState: BriefedApplicationState;
              readonly phase: ApplicationPhase | null;
              readonly detail: string | null;
              readonly runsSetup: boolean;
            },
          ) {
            const briefing = applicationBriefingOf({
              ...briefed,
              at: DateTime.toDateUtc(yield* DateTime.now),
              processes: sandboxSetup.processes,
              previews: sandboxSetup.processes.flatMap(({ ports }) =>
                ports.flatMap(({ name, preview }) => {
                  const url = sandboxSetup.env[previewEnvNameOf(name)];
                  if (!preview || url === undefined) return [];
                  return [{ name, url }];
                }),
              ),
              serviceNames: (sandboxSetup.services ?? []).map(({ name }) => name),
              envNames: Object.keys(forApplication(sandboxSetup).env).toSorted(),
              hasSetup: sandboxSetup.setup !== null,
            });
            return yield* execInSandbox({
              externalId,
              command: writeApplicationStateScript,
              cwd: SANDBOX_HOME,
              env: {
                SBX_APPLICATION_STATE: briefing.state,
                SBX_APPLICATION_STATUS: briefing.status,
                SBX_APPLICATION_NOTICE: briefing.notice,
                SBX_APPLICATION_JSON: briefing.json,
                SBX_APP_HELPER: sbxAppScript,
                SBX_APPLICATION_NOTICE_HOOK: applicationNoticeHookOf(applicationNoticeScript),
              },
              timeout: PROCESS_COMMAND_TIMEOUT,
            });
          },
          (writeState, _externalId, _sandboxSetup, briefed) =>
            asProviderStep(briefed.name, CommandResult)(writeState),
          Effect.flatMap((commandResult) => {
            if (commandResult.exitCode === 0) return Effect.void;
            return Effect.logWarning("Writing the app's state into the VM failed", {
              sandboxId,
              exitCode: commandResult.exitCode,
              outputTail: commandResult.outputTail,
            });
          }),
          Effect.catchTag("ProviderError", (providerError) =>
            Effect.logWarning("The app's state couldn't be written into the VM", {
              sandboxId,
              reason: providerError.message,
            }),
          ),
        );

        /** Every VM labelled with the sandbox but `keptExternalId`: a retried create can start a second one. */
        const destroyLeaks = (keptExternalId: string) =>
          providerClient
            .destroyLeaks({ sandboxId, keep: keptExternalId })
            .pipe(asProviderStep("DestroyLeaks", Schema.Void));

        /**
         * The VM the create made, by its id (a provider's list can lag a new VM), then every VM
         * labelled with the sandbox. Retries until done: once a delete took over, nothing else
         * would find them.
         */
        const destroyUnrecordedProviderSandboxes = (createdExternalId: string) =>
          providerClient
            .destroy(createdExternalId)
            .pipe(
              Effect.andThen(providerClient.destroyLeaks({ sandboxId })),
              asProviderStep("DestroyUnrecordedProviderSandboxes", Schema.Void, RETRY_UNTIL_DONE),
            );

        /** Destroys a VM that never got running; parks the call as a dead letter if that keeps failing. */
        const destroyOrParkProviderSandbox = (externalId: string) =>
          providerClient.destroy(externalId).pipe(
            asProviderStep("DestroyFailedProviderSandbox", Schema.Void, RETRY_FOR_TEN_MINUTES),
            Effect.catchTag("ProviderError", (error) =>
              deadLetter
                .park({
                  organizationId,
                  connectionId,
                  sandboxId,
                  operationId,
                  externalId,
                  action: DeadLetterActions.DestroyProviderSandbox,
                  error: error.message,
                })
                .pipe(asStep("ParkDeadLetter", Schema.Void)),
            ),
          );

        /**
         * In a delete, once its VMs are gone, so no connector holds the tunnel open: the tunnel and
         * its hostnames. One that can't be closed now goes with its row, and the hourly sweep
         * removes it at Cloudflare.
         */
        const closeTunnel = () =>
          tunnel.close(sandboxId).pipe(
            Effect.catch((error) =>
              Effect.logWarning("The sandbox's tunnel wasn't closed; the sweep closes it", {
                sandboxId,
                error,
              }),
            ),
            asStep("CloseTunnel", Schema.Void),
          );

        /**
         * The recorded VM and every other one labelled with the sandbox, retried until it
         * succeeds. A failure is recorded on the sandbox when its message differs from the last
         * one, so a delete that keeps failing the same way doesn't add an event every attempt.
         */
        const destroyProviderSandboxes = () => {
          let lastRecordedFailure: string | undefined;
          return Effect.gen(function* () {
            if (recordedExternalId !== null) yield* providerClient.destroy(recordedExternalId);
            yield* providerClient.destroyLeaks({ sandboxId });
          }).pipe(
            Effect.tapError(
              Effect.fnUntraced(function* (error) {
                if (error.message === lastRecordedFailure) return;
                lastRecordedFailure = error.message;
                yield* sandboxStore.record(
                  sandboxId,
                  SandboxEvent[SandboxEvents.Failed]({
                    operationId,
                    message: error.message,
                    releasesProviderSandbox: false,
                  }),
                );
              }),
            ),
            asProviderStep("DestroyProviderSandboxes", Schema.Void, RETRY_UNTIL_DONE),
          );
        };

        return {
          recordServiceResources,
          recordStartStep,
          markServiceResourcesDeleting,
          readServiceOutputs,
          readRepositoryVariables,
          useServiceEnv,
          recordProvisioned,
          recordSucceeded,
          recordFailed,
          requireRecordedExternalId,
          updateEnvironment,
          readProviderSandboxState,
          waitForProviderSandboxState,
          stopRunner,
          pauseProviderSandbox,
          resumeProviderSandbox,
          createProviderSandbox,
          stopSetup,
          recordWorkspaceReady,
          recordPlainReady,
          startSsh,
          readNewestCommit,
          prepareNewWorkspace,
          prepareWorkspace,
          resumeWorkspace,
          readProcessesCurrent,
          startApplication,
          writeApplicationState,
          recordWorkspaceUnprepared,
          checkHealth,
          destroyLeaks,
          destroyUnrecordedProviderSandboxes,
          destroyOrParkProviderSandbox,
          destroyProviderSandboxes,
          closeTunnel,
        };
      });

      return {
        readOperationInProgress,
        readSandboxSetup,
        reportPullRequest,
        readPullRequest,
        reportPullRequestDeleted,
        followPullRequestHead,
        readApplicationInProgress,
        recordApplicationState,
        recordApplicationStartStep,
        recordOutcome,
        readServiceResourcesBeingMade,
        awaitServiceResources,
        awaitServiceResourcesDeleted,
        stepsFor,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(Connection.layer),
    Layer.provide(DeadLetter.layer),
    Layer.provide(ServiceResourceStore.layer),
    Layer.provide(RepositoryVariable.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(GitHub.layer),
    Layer.provide(SandboxCredential.layer),
    Layer.provide(PullRequestReport.layer),
    Layer.provide(Tunnel.layer),
    Layer.provide(ServerConfig.layer),
  );
}
