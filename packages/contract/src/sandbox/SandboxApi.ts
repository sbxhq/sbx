import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { AgentVendorId } from "../agent/fields.ts";
import { RoleNotAllowed } from "../organization/errors.ts";
import { Authentication } from "../account/AccountApi.ts";
import { RunningSandboxLimitReached } from "../billing/errors.ts";
import { OperationId, ConnectionId, RepositoryId, SandboxId, UserId } from "../ids.ts";
import { RepositoryNotFound } from "../repository/errors.ts";
import { BranchName } from "../repository/fields.ts";
import { BaseImageNotBuilt, ConnectionUnavailable, NoConnection } from "../connection/errors.ts";
import { LoginUser } from "../connection/fields.ts";
import { ServicesNotConnected } from "../service/errors.ts";
import { IDLE_TIMEOUT_MINUTES, SandboxName } from "./fields.ts";
import { SandboxActionNotAllowed, SandboxCredentialRefused, SandboxNotFound } from "./errors.ts";
import { SshHost } from "./ssh.ts";
import {
  ApplicationState,
  SandboxAction,
  SandboxEventType,
  SandboxState,
  SandboxStatus,
  StartStep,
  StateDetail,
} from "./states.ts";

/**
 * How long a running sandbox may go unused before sbx pauses it, in minutes: its TTL. A preview
 * request, or starting to run, counts as use; a paused sandbox wakes on its next preview request.
 */
export const IdleTimeoutMinutes = Schema.Int.check(Schema.isBetween(IDLE_TIMEOUT_MINUTES)).annotate(
  { description: "Minutes a running sandbox may go unused before sbx pauses it" },
);
export type IdleTimeoutMinutes = typeof IdleTimeoutMinutes.Type;

export const DEFAULT_IDLE_TIMEOUT_MINUTES = 60;

/**
 * A sandbox of the repository, on the connection the repository runs on. Its checkout is on the
 * default branch unless `branch` names another; one GitHub doesn't have yet starts from the default
 * branch's newest commit and is pushed under its name.
 */
export const CreateSandbox = Schema.Struct({
  repositoryId: RepositoryId,
  branch: Schema.optionalKey(BranchName),
  name: Schema.optionalKey(SandboxName).annotate({
    description: "What to call it. Without one, its branch and when it started: main-dec30-1810",
  }),
  timeZone: Schema.optionalKey(Schema.String).annotate({
    description: "Time zone of the start time in the name, such as Europe/Berlin. UTC without one",
  }),
  idleTimeoutMinutes: Schema.optionalKey(IdleTimeoutMinutes),
});

export const ChangeIdleTimeout = Schema.Struct({ idleTimeoutMinutes: IdleTimeoutMinutes });

/** A port one of the recipe's processes opens as a preview, at the address sbx serves it. */
export const SandboxPreview = Schema.Struct({
  name: Schema.String,
  port: Schema.Int,
  url: Schema.String,
});
export type SandboxPreview = typeof SandboxPreview.Type;

export const SandboxDetails = Schema.Struct({
  id: SandboxId,
  /** None, with no branch, for a plain sandbox: an agent's, for a repository sbx doesn't know. */
  repositoryId: Schema.NullOr(RepositoryId),
  branch: Schema.NullOr(Schema.String),
  /** What a person called it, or its branch and when it started. */
  name: Schema.String,
  /** Its name in `~/.ssh/config`, which `sbx sandbox create` and `sbx ssh-config` write: `ssh <sshHost>` gets in. */
  sshHost: SshHost,
  /** Whom `ssh <sshHost>` logs in as: its provider's login user. */
  sshUser: LoginUser,
  /** The repository's checkout in the VM, where an editor opens it. */
  checkoutPath: Schema.String,
  connectionId: ConnectionId,
  state: SandboxState,
  status: SandboxStatus,
  applicationState: Schema.NullOr(ApplicationState),
  /** Why the application failed: what its setup, processes or health check printed. */
  applicationDetail: Schema.NullOr(Schema.String),
  stateDetail: Schema.NullOr(StateDetail),
  /** While it starts, or once that start failed: the step it is or was at, and since when. */
  startProgress: Schema.NullOr(Schema.Struct({ step: StartStep, since: Schema.Date })),
  actions: Schema.Array(SandboxAction),
  /** In the recipe's order. */
  previews: Schema.Array(SandboxPreview),
  idleTimeoutMinutes: IdleTimeoutMinutes,
  /** While it runs: when sbx pauses it unless it is used before. */
  pausesAt: Schema.NullOr(Schema.Date),
  /** None for a pull request's sandbox, which sbx started and which acts as its GitHub App. */
  createdByUserId: Schema.NullOr(UserId),
  /** The pull request it previews, on its branch; none for a sandbox a person started. */
  pullRequestNumber: Schema.NullOr(Schema.Int),
  /** The coding agent whose session runs in it; none for one a person or a pull request started. */
  agentVendorId: Schema.NullOr(AgentVendorId),
  createdAt: Schema.Date,
});
export type SandboxDetails = typeof SandboxDetails.Type;

export const SandboxHistoryEntry = Schema.Struct({
  type: SandboxEventType,
  fromState: Schema.NullOr(SandboxState),
  toState: Schema.NullOr(SandboxState),
  operationId: Schema.NullOr(OperationId),
  revision: Schema.Int,
  actorUserId: Schema.NullOr(UserId),
  /** Set when the change came from the provider: the id of the event it sent. */
  providerEventId: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  createdAt: Schema.Date,
});
export type SandboxHistoryEntry = typeof SandboxHistoryEntry.Type;

/** The GitHub user git and gh in a sandbox act as: who its commits name. */
export const SandboxGitHubPerson = Schema.Struct({
  login: Schema.String,
  name: Schema.String,
  /** GitHub's noreply address, so commits link to the person's profile. */
  email: Schema.String,
});

/**
 * What git and gh in a sandbox act with on GitHub: its creator's token narrowed to its repository
 * while they can push to it (else the App's), the App's read-only token, or none (anonymous). `note`
 * says why it can't push, for them to print.
 */
export const SandboxGitHubAccess = Schema.Struct({
  token: Schema.NullOr(Schema.RedactedFromValue(Schema.String)),
  person: Schema.NullOr(SandboxGitHubPerson),
  note: Schema.NullOr(Schema.String),
});
export type SandboxGitHubAccess = typeof SandboxGitHubAccess.Type;

const sandboxParams = { sandboxId: SandboxId };

const actionResponse = {
  params: sandboxParams,
  success: SandboxDetails,
  // Resuming or restarting a sandbox that isn't running makes it run, which the plan limits.
  error: [SandboxNotFound, SandboxActionNotAllowed, RunningSandboxLimitReached, RoleNotAllowed],
};

export class SandboxApi extends HttpApiGroup.make("sandbox")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(SandboxDetails) }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateSandbox,
      success: SandboxDetails,
      error: [
        RepositoryNotFound,
        NoConnection,
        ConnectionUnavailable,
        BaseImageNotBuilt,
        ServicesNotConnected,
        RunningSandboxLimitReached,
      ],
    }),
    HttpApiEndpoint.get("get", "/:sandboxId", {
      params: sandboxParams,
      success: SandboxDetails,
      error: SandboxNotFound,
    }),
    HttpApiEndpoint.get("history", "/:sandboxId/history", {
      params: sandboxParams,
      success: Schema.Array(SandboxHistoryEntry),
      error: SandboxNotFound,
    }),
    HttpApiEndpoint.put("changeIdleTimeout", "/:sandboxId/idle-timeout", {
      params: sandboxParams,
      payload: ChangeIdleTimeout,
      success: SandboxDetails,
      error: [SandboxNotFound, RoleNotAllowed],
    }),
    HttpApiEndpoint.post("pause", "/:sandboxId/pause", actionResponse),
    HttpApiEndpoint.post("resume", "/:sandboxId/resume", actionResponse),
    HttpApiEndpoint.post("restart", "/:sandboxId/restart", actionResponse),
    HttpApiEndpoint.delete("delete", "/:sandboxId", actionResponse),
  )
  .middleware(Authentication)
  // After the middleware, so no session: the sandbox's credential, which its VM holds, is the
  // bearer token. Asked by git and gh in the VM on every call.
  .add(
    HttpApiEndpoint.post("getSandboxGitHubAccess", "/github-token", {
      headers: { authorization: Schema.String },
      success: SandboxGitHubAccess,
      error: SandboxCredentialRefused,
    }),
  )
  .prefix("/api/sandboxes") {}
