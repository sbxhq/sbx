import {
  SandboxSize,
  OrganizationId,
  ConnectionId,
  RecipeProcess,
  ServiceId,
  TransientSandboxState,
  UserId,
} from "@sbx/contract";
import * as Schema from "effect/Schema";

import { ImageStep } from "../connection/provider/image.ts";
import { ProviderSandboxStates } from "../connection/provider/ProviderClient.ts";

export const OperationInProgress = Schema.Struct({
  operation: TransientSandboxState,
  organizationId: OrganizationId,
  connectionId: ConnectionId,
  externalId: Schema.NullOr(Schema.String),
  /** Optional so an operation journaled before it existed replays (as polling). */
  receivesEvents: Schema.optional(Schema.Boolean),
});
export type OperationInProgress = typeof OperationInProgress.Type;

export const ApplicationInProgress = Schema.Struct({
  organizationId: OrganizationId,
  connectionId: ConnectionId,
  externalId: Schema.String,
  receivesEvents: Schema.Boolean,
});

/** A service the recipe names, with its options as written: made before the app's commands. */
const SetupService = Schema.Struct({
  name: Schema.String,
  serviceId: ServiceId,
  options: Schema.JsonObject,
});
type SetupService = typeof SetupService.Type;

/**
 * What a sandbox starts from and how its app runs, read once per operation from its repository's
 * template and recipe as they are then. Without a template (`fromTemplate` false) a new VM starts
 * from the connection's base image and runs `repositorySteps` first.
 */
export const SandboxSetup = Schema.Struct({
  image: Schema.String,
  fromTemplate: Schema.Boolean,
  size: SandboxSize,
  /** The recipe's steps, the clone, `mise install` and `prepare`: what a template build runs. */
  repositorySteps: Schema.Array(ImageStep),
  /** What a kept VM runs again once the recipe changed since it was prepared: no clone. */
  recipeStepsInCheckout: Schema.Array(ImageStep),
  /** The recipe a VM is prepared for, kept in it, so a restart knows when the recipe changed. */
  recipeFingerprint: Schema.String,
  checkout: Schema.Struct({
    path: Schema.String,
    branch: Schema.String,
    /** Optional so an operation journaled before it existed replays (as `branch`). */
    defaultBranch: Schema.optionalKey(Schema.String),
  }),
  setup: Schema.NullOr(Schema.String),
  /** The recipe's processes, by name, each with the ports the health check waits for. */
  processes: Schema.Array(RecipeProcess),
  healthTimeoutSeconds: Schema.Int,
  /** Previews and the sandbox filled in; service outputs and variables are, for the app's commands only. */
  env: Schema.Record(Schema.String, Schema.String),
  /** Optional so an operation journaled before it existed replays (as none). */
  services: Schema.optional(Schema.Array(SetupService)),
  /**
   * The repository on GitHub, which git in the VM reads as the App's installation where it has
   * one. Optional so an operation journaled before it existed replays (cloning anonymously).
   */
  repository: Schema.optional(
    Schema.Struct({
      owner: Schema.String,
      name: Schema.String,
      githubId: Schema.NullOr(Schema.Int),
      githubInstallationId: Schema.NullOr(Schema.Int),
    }),
  ),
  /**
   * Who created it, whom git in the VM names in commits; none for a pull request's. Optional so an
   * operation journaled before it existed replays (naming no one).
   */
  createdByUserId: Schema.optional(Schema.NullOr(UserId)),
  /**
   * The pull request it previews and the head its checkout moves to; none for a person's sandbox,
   * and optional so an operation journaled before it existed replays.
   */
  pullRequest: Schema.optional(
    Schema.NullOr(Schema.Struct({ number: Schema.Int, head: Schema.String })),
  ),
  /**
   * A sandbox without a repository: the base image and SSH, with no checkout, recipe, app or
   * GitHub access. Optional so an operation journaled before it existed replays (as false).
   */
  plain: Schema.optionalKey(Schema.Boolean),
});
export type SandboxSetup = typeof SandboxSetup.Type;

/**
 * What writing an operation's outcome came to: `Recorded`, or `Stale` when the operation no
 * longer owns the sandbox (a delete took over, or the sandbox is gone).
 */
export const OutcomeRecordings = { Recorded: "recorded", Stale: "stale" } as const;

export const OutcomeRecording = Schema.Literals(Object.values(OutcomeRecordings));
export type OutcomeRecording = typeof OutcomeRecording.Type;

/** The VM states an operation waits for. */
export const WaitTarget = Schema.Literals([
  ProviderSandboxStates.Running,
  ProviderSandboxStates.Paused,
]);
export type WaitTarget = typeof WaitTarget.Type;
