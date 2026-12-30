import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RequiredAction } from "../organization/roles.ts";
import { Authentication } from "../account/AccountApi.ts";
import { PlanFeatureNotIncluded, RepositoryLimitReached } from "../billing/errors.ts";
import { NoConnection } from "../connection/errors.ts";
import { GitHubLinkBroken } from "../github/errors.ts";
import { ConnectionId, RepositoryId, UserId } from "../ids.ts";
import {
  BranchesUnavailable,
  GitHubAppNotInstalled,
  GitHubRepositoryNotFound,
  PushAccessRequired,
  RecipeInvalid,
  RepositoryAlreadyAdded,
  RepositoryInUse,
  RepositoryNotFound,
  TemplateBuilding,
} from "./errors.ts";
import { ImageStatus } from "../image/fields.ts";
import {
  BranchName,
  PreviewAccess,
  PullRequestSandboxSetting,
  RecipeFiles,
  RecipeIssue,
  RepositoryName,
  RepositoryOwner,
} from "./fields.ts";

/**
 * One of the organization's repositories. `connectionId` is the connection it runs on, none until it
 * is connected; `recipeSavedAt` is none until its recipe is saved. `githubId` is GitHub's id for it,
 * none for one added before sbx read it from GitHub; `githubInstallationId` is the GitHub App's
 * installation that reaches it, none when sbx clones it anonymously. `private` is as GitHub last
 * said, none until sbx has read it: a private one without an installation can't be cloned.
 * `addedWithPushAccess` is whether whoever added it could push to it; only then does it get the
 * installation, since anyone can add a public repository. `pushAccessLostAt` is when sbx found that
 * no member can push to it anymore, none while one can; while set it gets no installation either.
 */
export const RepositoryDetails = Schema.Struct({
  id: RepositoryId,
  owner: RepositoryOwner,
  name: RepositoryName,
  defaultBranch: BranchName,
  githubId: Schema.NullOr(Schema.Int),
  githubInstallationId: Schema.NullOr(Schema.Int),
  addedWithPushAccess: Schema.Boolean,
  pushAccessLostAt: Schema.NullOr(Schema.Date),
  private: Schema.NullOr(Schema.Boolean),
  connectionId: Schema.NullOr(ConnectionId),
  previewAccess: PreviewAccess,
  pullRequestSandboxes: PullRequestSandboxSetting,
  createdAt: Schema.Date,
  recipeSavedAt: Schema.NullOr(Schema.Date),
});
export type RepositoryDetails = typeof RepositoryDetails.Type;

/** A repository on GitHub, by its name there; sbx reads its default branch from GitHub. */
export const AddRepository = Schema.Struct({
  owner: RepositoryOwner,
  name: RepositoryName,
  connectionId: Schema.NullOr(ConnectionId),
});
export type AddRepository = typeof AddRepository.Type;

/** The connection the repository runs on from now, or none to disconnect it. */
export const ChangeRepositoryConnection = Schema.Struct({
  connectionId: Schema.NullOr(ConnectionId),
});
export type ChangeRepositoryConnection = typeof ChangeRepositoryConnection.Type;

export const ChangePreviewAccess = Schema.Struct({ previewAccess: PreviewAccess });
export type ChangePreviewAccess = typeof ChangePreviewAccess.Type;

export const ChangePullRequestSandboxes = Schema.Struct({
  pullRequestSandboxes: PullRequestSandboxSetting,
});
export type ChangePullRequestSandboxes = typeof ChangePullRequestSandboxes.Type;

/** The repository's recipe; a starter, with no `updatedAt`, until one is saved. */
export const RepositoryRecipe = Schema.Struct({
  ...RecipeFiles.fields,
  updatedAt: Schema.NullOr(Schema.Date),
  updatedByUserId: Schema.NullOr(UserId),
});
export type RepositoryRecipe = typeof RepositoryRecipe.Type;

/**
 * The repository's template on the connection it runs on: none before its first build. `upToDate`
 * is false once the recipe changed since the image sandboxes start from was built. `refreshable`
 * says a refresh can bring it to the default branch's newest commit by running only the fetch,
 * `mise install` and `prepare` on it; otherwise a refresh builds it in full. `refreshing` says the
 * build in progress is such a refresh. `builtCommit` is the default branch's commit it was built
 * from (or a newer one), `defaultBranchHead` the newest sbx heard of; it is `behind` when they
 * differ.
 */
export const TemplateDetails = Schema.Struct({
  connectionId: ConnectionId,
  status: ImageStatus,
  /** When its latest build began. */
  startedAt: Schema.Date,
  error: Schema.NullOr(Schema.String),
  builtAt: Schema.NullOr(Schema.Date),
  builtCommit: Schema.NullOr(Schema.String),
  defaultBranchHead: Schema.NullOr(Schema.String),
  behind: Schema.Boolean,
  upToDate: Schema.Boolean,
  refreshable: Schema.Boolean,
  refreshing: Schema.Boolean,
});
export type TemplateDetails = typeof TemplateDetails.Type;

/** The last part of what the template's latest build printed. */
export const TemplateLog = Schema.Struct({ log: Schema.String });

/** How many branches `listBranches` reads from GitHub at most, besides the default one. */
export const LISTED_BRANCHES = 500;

export const RecipeCheck = Schema.Struct({ issues: Schema.Array(RecipeIssue) });

const repositoryParams = { repositoryId: RepositoryId };

export class RepositoryApi extends HttpApiGroup.make("repository")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(RepositoryDetails) }),
    HttpApiEndpoint.post("add", "/", {
      payload: AddRepository,
      success: RepositoryDetails,
      error: [
        RepositoryAlreadyAdded,
        NoConnection,
        GitHubRepositoryNotFound,
        GitHubAppNotInstalled,
        PushAccessRequired,
        GitHubLinkBroken,
        RepositoryLimitReached,
      ],
    }),
    HttpApiEndpoint.get("get", "/:repositoryId", {
      params: repositoryParams,
      success: RepositoryDetails,
      error: RepositoryNotFound,
    }),
    HttpApiEndpoint.delete("remove", "/:repositoryId", {
      params: repositoryParams,
      error: [RepositoryNotFound, RepositoryInUse],
    }).annotate(RequiredAction, "manageRepositorySettings"),
    HttpApiEndpoint.put("changeConnection", "/:repositoryId/connection", {
      params: repositoryParams,
      payload: ChangeRepositoryConnection,
      success: RepositoryDetails,
      error: [RepositoryNotFound, NoConnection],
    }).annotate(RequiredAction, "manageRepositorySettings"),
    HttpApiEndpoint.put("changePreviewAccess", "/:repositoryId/preview-access", {
      params: repositoryParams,
      payload: ChangePreviewAccess,
      success: RepositoryDetails,
      error: [RepositoryNotFound, PlanFeatureNotIncluded],
    }).annotate(RequiredAction, "manageRepositorySettings"),
    // Turning it on needs the App's events; on, it starts the open pull requests' sandboxes.
    HttpApiEndpoint.put("changePullRequestSandboxes", "/:repositoryId/pull-request-sandboxes", {
      params: repositoryParams,
      payload: ChangePullRequestSandboxes,
      success: RepositoryDetails,
      error: [RepositoryNotFound, GitHubAppNotInstalled, PlanFeatureNotIncluded],
    }).annotate(RequiredAction, "manageRepositorySettings"),
    // The default branch, then the others by name as GitHub lists them, up to LISTED_BRANCHES; a
    // sandbox can be on one past them, or on a new one.
    HttpApiEndpoint.get("listBranches", "/:repositoryId/branches", {
      params: repositoryParams,
      success: Schema.Array(Schema.String),
      error: [RepositoryNotFound, BranchesUnavailable],
    }),
    HttpApiEndpoint.get("recipe", "/:repositoryId/recipe", {
      params: repositoryParams,
      success: RepositoryRecipe,
      error: RepositoryNotFound,
    }),
    HttpApiEndpoint.put("saveRecipe", "/:repositoryId/recipe", {
      params: repositoryParams,
      payload: RecipeFiles,
      success: RepositoryRecipe,
      error: [RepositoryNotFound, RecipeInvalid],
    }),
    HttpApiEndpoint.get("template", "/:repositoryId/template", {
      params: repositoryParams,
      success: Schema.NullOr(TemplateDetails),
      error: RepositoryNotFound,
    }),
    HttpApiEndpoint.post("buildTemplate", "/:repositoryId/template", {
      params: repositoryParams,
      success: TemplateDetails,
      error: [RepositoryNotFound, NoConnection, TemplateBuilding],
    }),
    HttpApiEndpoint.post("refreshTemplate", "/:repositoryId/template/refresh", {
      params: repositoryParams,
      success: TemplateDetails,
      error: [RepositoryNotFound, NoConnection, TemplateBuilding],
    }),
    HttpApiEndpoint.get("templateLog", "/:repositoryId/template/log", {
      params: repositoryParams,
      success: TemplateLog,
      error: RepositoryNotFound,
    }),
    HttpApiEndpoint.post("checkRecipe", "/recipe-check", {
      payload: RecipeFiles,
      success: RecipeCheck,
    }),
  )
  .middleware(Authentication)
  .prefix("/api/repositories") {}
