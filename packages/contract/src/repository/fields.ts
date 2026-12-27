import * as Schema from "effect/Schema";

/** A GitHub account or organization name. */
export const RepositoryOwner = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u, {
    message: "Enter the account or organization, like acme",
  }),
);

/** A repository's name on GitHub. */
export const RepositoryName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._-]{1,100}$/u, {
    message: "Enter the repository's name, like web",
  }),
);

/** What `git check-ref-format --branch` accepts. */
export const BranchName = Schema.String.check(
  Schema.isPattern(
    /^(?![/-])(?!HEAD$)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)(?!.*(?:^|\/)\.)(?!.*\.lock(?:\/|$))(?!.*[/.]$)[^\s\p{Cc}~^:?*[\\]{1,255}$/u,
    {
      message: "Enter a branch name, like main",
    },
  ),
);

/**
 * Who may open a repository's previews: anyone with the link, or the members of its organization,
 * signed in.
 */
export const PreviewAccesses = { Public: "public", Organization: "organization" } as const;

export const PreviewAccess = Schema.Literals(Object.values(PreviewAccesses));
export type PreviewAccess = typeof PreviewAccess.Type;

/**
 * Which of a repository's pull requests get a sandbox: none, every one, or those labelled
 * `PREVIEW_LABEL`. Either way only a member's, or one a member labelled, and never a fork's.
 */
export const PullRequestSandboxSettings = {
  Off: "off",
  All: "all",
  Labelled: "labelled",
} as const;

export const PullRequestSandboxSetting = Schema.Literals(Object.values(PullRequestSandboxSettings));
export type PullRequestSandboxSetting = typeof PullRequestSandboxSetting.Type;

/** The label that asks for a pull request's sandbox, as the old sbx used it. */
export const PREVIEW_LABEL = "preview";

export const REPOSITORY_VARIABLE_LIMIT = 100;

/** A variable's value: anything up to 64 KiB, so a PEM key fits. */
export const RepositoryVariableValue = Schema.String.check(
  Schema.isMaxLength(65_536, { message: "Keep the value under 64 KiB" }),
);

/**
 * What a variable's value is: a config one members can read back and `sbx env
 * pull` writes out; a secret one is never shown again.
 */
export const RepositoryVariableTypes = { Config: "config", Secret: "secret" } as const;

export const RepositoryVariableType = Schema.Literals(Object.values(RepositoryVariableTypes));
export type RepositoryVariableType = typeof RepositoryVariableType.Type;

/** A recipe's two files, as the person or agent wrote them. */
export const RecipeFiles = Schema.Struct({
  dockerfile: Schema.String,
  sbxYaml: Schema.String,
});
export type RecipeFiles = typeof RecipeFiles.Type;

export const RecipeFileNames = { Dockerfile: "Dockerfile", SbxYaml: "sbx.yaml" } as const;

export const RecipeFileName = Schema.Literals(Object.values(RecipeFileNames));
export type RecipeFileName = typeof RecipeFileName.Type;

/** One problem in a recipe, on a line of one of its files (1 for the whole file). */
export const RecipeIssue = Schema.Struct({
  file: RecipeFileName,
  line: Schema.Int,
  message: Schema.String,
});
export type RecipeIssue = typeof RecipeIssue.Type;

/** A name a shell can export. */
export const EnvName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u, {
    message: "Use letters, digits and underscores, not starting with a digit",
  }),
);
