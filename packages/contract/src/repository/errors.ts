import * as Schema from "effect/Schema";

import { ConnectionId } from "../ids.ts";

import { RecipeIssue } from "./recipe.ts";

export class RepositoryNotFound extends Schema.TaggedError<RepositoryNotFound>()(
  "RepositoryNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The organization already has this repository. */
export class RepositoryAlreadyAdded extends Schema.TaggedError<RepositoryAlreadyAdded>()(
  "RepositoryAlreadyAdded",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A repository with sandboxes can't be removed. */
export class RepositoryInUse extends Schema.TaggedError<RepositoryInUse>()(
  "RepositoryInUse",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The recipe wasn't saved; `issues` says what to fix. */
export class RecipeInvalid extends Schema.TaggedError<RecipeInvalid>()(
  "RecipeInvalid",
  { issues: Schema.Array(RecipeIssue), message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** The repository's template is being built already. */
export class TemplateBuilding extends Schema.TaggedError<TemplateBuilding>()(
  "TemplateBuilding",
  { connectionId: ConnectionId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** GitHub has no such repository that the person, or anyone for a public one, can see. */
export class GitHubRepositoryNotFound extends Schema.TaggedError<GitHubRepositoryNotFound>()(
  "GitHubRepositoryNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** A private repository that none of sbx's GitHub App's installations reaches. */
export class GitHubAppNotInstalled extends Schema.TaggedError<GitHubAppNotInstalled>()(
  "GitHubAppNotInstalled",
  { message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** Adding a private repository takes someone who can push to it. */
export class PushAccessRequired extends Schema.TaggedError<PushAccessRequired>()(
  "PushAccessRequired",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

/** GitHub didn't answer with the repository's branches; one can still be named by hand. */
export class BranchesUnavailable extends Schema.TaggedError<BranchesUnavailable>()(
  "BranchesUnavailable",
  { message: Schema.String },
  { httpApiStatus: 502 },
) {}

export class RepositoryVariableNotFound extends Schema.TaggedError<RepositoryVariableNotFound>()(
  "RepositoryVariableNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

export class RepositoryVariableLimitReached extends Schema.TaggedError<RepositoryVariableLimitReached>()(
  "RepositoryVariableLimitReached",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}
