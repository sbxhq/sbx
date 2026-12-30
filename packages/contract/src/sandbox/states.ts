import * as Schema from "effect/Schema";

export const SandboxStates = {
  Running: "running",
  Paused: "paused",
  Failed: "failed",
  Creating: "creating",
  Restarting: "restarting",
  Updating: "updating",
  Pausing: "pausing",
  Resuming: "resuming",
  Deleting: "deleting",
} as const;

export const SandboxEvents = {
  Create: "create",
  Pause: "pause",
  Resume: "resume",
  Restart: "restart",
  Delete: "delete",
  UpdateEnvironment: "update_environment",
  Provisioned: "provisioned",
  Succeeded: "succeeded",
  Failed: "failed",
  ProviderMissing: "provider_missing",
  ApplicationChanged: "application_changed",
} as const;

export const SandboxState = Schema.Literals(Object.values(SandboxStates));
export type SandboxState = typeof SandboxState.Type;

export const StableSandboxState = Schema.Literals([
  SandboxStates.Running,
  SandboxStates.Paused,
  SandboxStates.Failed,
]);
export type StableSandboxState = typeof StableSandboxState.Type;

export const TransientSandboxState = Schema.Literals([
  SandboxStates.Creating,
  SandboxStates.Restarting,
  SandboxStates.Updating,
  SandboxStates.Pausing,
  SandboxStates.Resuming,
  SandboxStates.Deleting,
]);
export type TransientSandboxState = typeof TransientSandboxState.Type;

/** A sandbox that runs or is on its way to running: what a plan's running limit counts. */
export const RunningSandboxState = Schema.Literals([
  SandboxStates.Running,
  SandboxStates.Creating,
  SandboxStates.Resuming,
  SandboxStates.Restarting,
  SandboxStates.Updating,
]);
export const isRunningSandboxState = Schema.is(RunningSandboxState);

/** Whether a sandbox is in the middle of an operation. */
export const isTransientSandboxState = Schema.is(TransientSandboxState);

export const SandboxEventType = Schema.Literals(Object.values(SandboxEvents));
export type SandboxEventType = typeof SandboxEventType.Type;

/** `unprepared`: the VM runs, but its workspace (the checkout an agent works in) couldn't be made. */
export const ApplicationState = Schema.Literals([
  "starting",
  "healthy",
  "unverified",
  "stopped",
  "failed",
  "unprepared",
]);
export type ApplicationState = typeof ApplicationState.Type;

/**
 * How far a start is: the VM, the repository's checkout with the recipe's steps, the services'
 * resources, the recipe's setup, then its processes until they answer.
 */
export const StartStep = Schema.Literals(["machine", "repository", "services", "setup", "app"]);
export type StartStep = typeof StartStep.Type;

/** The application states that keep why, in `application_detail`. */
export const ExplainedApplicationState = ApplicationState.pick(["failed", "unprepared"]);
export const isExplainedApplicationState = Schema.is(ExplainedApplicationState);

/** The app came up, checked by its health check or without one: what onboarding ends with. */
export const isWorkingApplicationState = Schema.is(
  ApplicationState.pick(["healthy", "unverified"]),
);

export const SandboxAction = Schema.Literals([
  SandboxEvents.Pause,
  SandboxEvents.Resume,
  SandboxEvents.Restart,
  SandboxEvents.Delete,
]);
export type SandboxAction = typeof SandboxAction.Type;

/** The actions that leave a sandbox running: a plan's running limit can refuse them. */
export const StartingAction = Schema.Literals([SandboxEvents.Resume, SandboxEvents.Restart]);
export const isStartingAction = Schema.is(StartingAction);

/** What a person sees: the sandbox's state, or while it runs, its application's. */
export const SandboxStatuses = {
  Creating: SandboxStates.Creating,
  Starting: "starting",
  Ready: "ready",
  Unverified: "unverified",
  ApplicationStopped: "application_stopped",
  ApplicationFailed: "application_failed",
  Unprepared: "unprepared",
  Restarting: SandboxStates.Restarting,
  Updating: SandboxStates.Updating,
  Pausing: SandboxStates.Pausing,
  Paused: SandboxStates.Paused,
  Resuming: SandboxStates.Resuming,
  Failed: SandboxStates.Failed,
  Deleting: SandboxStates.Deleting,
} as const;

export const SandboxStatus = Schema.Literals(Object.values(SandboxStatuses));
export type SandboxStatus = typeof SandboxStatus.Type;

export const OperationFailed = Schema.TaggedStruct("OperationFailed", {
  operation: TransientSandboxState,
  message: Schema.String,
});

export const ProviderMissing = Schema.TaggedStruct("ProviderMissing", {});

/** Why a sandbox is failed, or why its last delete attempt failed. */
export const StateDetail = Schema.Union([OperationFailed, ProviderMissing]);
export type StateDetail = typeof StateDetail.Type;
