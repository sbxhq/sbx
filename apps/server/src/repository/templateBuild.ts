import * as Crypto from "node:crypto";

import * as Schema from "effect/Schema";

import {
  checkoutPathOf,
  DEFAULT_SANDBOX_SIZE,
  dockerfileInstructions,
  type RecipeFiles,
  recipeSettingsOf,
  SANDBOX_HOME,
  SANDBOX_USER,
} from "@sbx/contract";

import { BASE_IMAGE, ImageStep } from "../connection/provider/image.ts";
import { ImageSource } from "../connection/provider/ProviderClient.ts";
import { loginShellCommand, shellQuote } from "../connection/provider/shell.ts";
import { cloneUrlOf, type GitAuthorization } from "../github/gitAccess.ts";

export type TemplateRepository = {
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
};

/** The recipe's Dockerfile after `FROM sbx`; its `RUN` lines run as the sandbox user. */
const recipeStepsOf = (dockerfile: string): Array<ImageStep> =>
  dockerfileInstructions(dockerfile)
    .instructions.slice(1)
    .flatMap((instruction): Array<ImageStep> => {
      if (instruction.keyword === "RUN") {
        return [ImageStep.cases.Run.make({ command: instruction.argument, user: SANDBOX_USER })];
      }
      if (instruction.keyword === "ENV") {
        return instruction.env.map(({ name, value }) => ImageStep.cases.Env.make({ name, value }));
      }
      if (instruction.keyword === "WORKDIR") {
        return [ImageStep.cases.Workdir.make({ path: instruction.argument })];
      }
      return [];
    });

/** `git`, with the token's setting for this one command where there is one. */
const gitWith = (gitAuthorization: GitAuthorization | null) => {
  if (gitAuthorization === null) return "git";
  return `git -c ${shellQuote(`${gitAuthorization.key}=${gitAuthorization.value}`)}`;
};

const cloneCommandOf = (
  templateRepository: TemplateRepository,
  gitAuthorization: GitAuthorization | null,
) => {
  const checkoutPath = checkoutPathOf(templateRepository.name);
  const repositoryUrl = cloneUrlOf(templateRepository.owner, templateRepository.name);
  return `rm -rf ${shellQuote(checkoutPath)} && ${gitWith(gitAuthorization)} clone --depth 1 --branch ${shellQuote(templateRepository.defaultBranch)} ${shellQuote(repositoryUrl)} ${shellQuote(checkoutPath)}`;
};

/**
 * What the recipe adds to sbx's base: its steps, then the repository cloned with the tools its
 * `mise.toml` names installed, then its `prepare` in the checkout. A template is built from them; a
 * sandbox without one runs them.
 */
export const repositoryStepsOf = (
  templateRepository: TemplateRepository,
  recipeFiles: RecipeFiles,
  gitAuthorization: GitAuthorization | null,
  branch: string = templateRepository.defaultBranch,
): Array<ImageStep> => [
  ...recipeStepsOf(recipeFiles.dockerfile),
  // The clone replaces the checkout's folder, so it runs from the home, not a recipe's WORKDIR.
  ImageStep.cases.Workdir.make({ path: SANDBOX_HOME }),
  ImageStep.cases.Run.make({
    command: cloneCommandOf(templateRepository, gitAuthorization),
    user: SANDBOX_USER,
  }),
  ImageStep.cases.Workdir.make({ path: checkoutPathOf(templateRepository.name) }),
  ...branchStepsOf(templateRepository, branch, gitAuthorization),
  ImageStep.cases.Run.make({ command: "mise install", user: SANDBOX_USER }),
  ...prepareStepsOf(recipeFiles),
];

/** None on the default branch, which the clone checked out, so a template's steps stay the same. */
const branchStepsOf = (
  templateRepository: TemplateRepository,
  branch: string,
  gitAuthorization: GitAuthorization | null,
): Array<ImageStep> => {
  if (branch === templateRepository.defaultBranch) return [];
  return [
    ImageStep.cases.Run.make({
      command: checkoutBranchCommandOf(branch, templateRepository.defaultBranch, gitAuthorization),
      user: SANDBOX_USER,
    }),
  ];
};

/** The recipe's `prepare` as a step, run from the checkout; none when the recipe has none. */
const prepareStepsOf = (recipeFiles: RecipeFiles): Array<ImageStep> => {
  const { prepare } = recipeSettingsOf(recipeFiles.sbxYaml);
  if (prepare === undefined) return [];
  return [ImageStep.cases.Run.make({ command: loginShellCommand(prepare), user: SANDBOX_USER })];
};

/**
 * Moves the checkout's branch to a commit, fetched by its id: a pull request's head as sbx last
 * heard it, which the branch may have moved past since.
 */
export const checkoutCommitCommandOf = (branch: string, commit: string) =>
  `git fetch --depth 1 origin ${shellQuote(commit)} && git checkout -f -B ${shellQuote(branch)} ${shellQuote(commit)}`;

/**
 * Brings a checkout to the tip of `branch`. Ignored files, such as what `prepare` installed and
 * built, stay, so installs and builds after it only catch up.
 */
const fetchBranchCommandOf = (branch: string, gitAuthorization: GitAuthorization | null) =>
  `${gitWith(gitAuthorization)} fetch --depth 1 origin ${shellQuote(branch)} && git reset --hard FETCH_HEAD`;

const remoteRefOf = (branch: string) =>
  shellQuote(`+refs/heads/${branch}:refs/remotes/origin/${branch}`);

/**
 * Puts a checkout of the default branch on the tip of `branch`. A branch GitHub has is fetched and
 * tracked (the shallow clone fetches only the default branch, so it is added to what `git fetch`
 * brings). One it doesn't have (`ls-remote` answers 2) starts from the default branch's newest
 * commit, and its first `git push` creates it under its name.
 */
export const checkoutBranchCommandOf = (
  branch: string,
  defaultBranch: string,
  gitAuthorization: GitAuthorization | null,
) => {
  if (branch === defaultBranch) return fetchBranchCommandOf(branch, gitAuthorization);
  const git = gitWith(gitAuthorization);
  const quotedBranch = shellQuote(branch);
  const existing = `git remote set-branches --add origin ${quotedBranch} && ${git} fetch --depth 1 origin ${remoteRefOf(branch)} && git checkout -f -B ${quotedBranch} ${shellQuote(`origin/${branch}`)}`;
  const created = `${git} fetch --depth 1 origin ${remoteRefOf(defaultBranch)} && git checkout -f --no-track -B ${quotedBranch} ${shellQuote(`origin/${defaultBranch}`)} && git config push.autoSetupRemote true`;
  return `${git} ls-remote --exit-code --heads origin ${shellQuote(`refs/heads/${branch}`)} > /dev/null; case $? in 0) ${existing} ;; 2) ${created} ;; *) false ;; esac`;
};

/**
 * Fetches only when the checkout isn't at the newest commit yet. What a build changed in tracked
 * files is undone either way, but a checkout without changes isn't reset: a reset reads every folder
 * of the commit again, which takes seconds on a disk that loads as it is read.
 */
export const fetchUnlessAtCommand = (newestCommit: string, fetchCommand: string) =>
  `if [ "$(git rev-parse HEAD)" = ${shellQuote(newestCommit)} ]; then { git diff-files --quiet && git diff-index --cached --quiet HEAD; } || git reset --hard; else ${fetchCommand}; fi`;

/**
 * Checks every tracked file before a command that moves the checkout. `git reset --hard` and
 * `git checkout -f` check them one after another, and on a new VM each check can wait for a disk
 * that loads as it is read; `diff-files` checks them in parallel, and takes no lock a stopped
 * command could leave behind. It fails when a build changed a file, which the command then undoes.
 */
export const afterParallelFileCheck = (checkoutCommand: string) =>
  `git diff-files --quiet; ${checkoutCommand}`;

/**
 * A template build's last step: undoes what the build changed in tracked files, so a sandbox has
 * nothing to reset, and writes git's index later than the files it lists. A clone writes both in the
 * same second, and git then reads every file's content to know that none changed, in each sandbox.
 */
const settleCheckoutStep = ImageStep.cases.Run.make({
  command: "sleep 2 && git reset --hard",
  user: SANDBOX_USER,
});

/**
 * What refreshes a template on a newer commit of its default branch: in the checkout it already
 * has, the branch fetched, the tools its `mise.toml` names installed and the recipe's `prepare` run
 * again. Neither the Dockerfile's steps nor the clone run. The fetch names the build, so a provider
 * that answers an identical build with its earlier image still runs it.
 */
export const refreshStepsOf = (
  templateRepository: TemplateRepository,
  recipeFiles: RecipeFiles,
  buildName: string,
  gitAuthorization: GitAuthorization | null,
): Array<ImageStep> => [
  ImageStep.cases.Workdir.make({ path: checkoutPathOf(templateRepository.name) }),
  ImageStep.cases.Run.make({
    command: `${fetchBranchCommandOf(templateRepository.defaultBranch, gitAuthorization)} # ${buildName}`,
    user: SANDBOX_USER,
  }),
  ImageStep.cases.Run.make({ command: "mise install", user: SANDBOX_USER }),
  ...prepareStepsOf(recipeFiles),
  settleCheckoutStep,
];

/**
 * What a kept checkout runs again once the recipe changed: the repository steps without the
 * clone, which deletes the checkout and whatever work is in it.
 */
export const recipeStepsInCheckoutOf = (
  templateRepository: TemplateRepository,
  recipeFiles: RecipeFiles,
): Array<ImageStep> => {
  const cloneCommand = cloneCommandOf(templateRepository, null);
  return repositoryStepsOf(templateRepository, recipeFiles, null).filter(
    (imageStep) => !ImageStep.guards.Run(imageStep) || imageStep.command !== cloneCommand,
  );
};

/** The same value, the same fingerprint: what an image or a prepared VM was made from. */
export const fingerprintOf = (value: Schema.Json) =>
  Crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * What a connection's base image build makes, and the fingerprint of its steps, which says whether
 * a built base image is still the one this code builds.
 */
export const baseImageBuild = {
  from: ImageSource.PublicImage({ image: BASE_IMAGE.from }),
  stepsWith: (): ReadonlyArray<ImageStep> => BASE_IMAGE.steps,
  size: DEFAULT_SANDBOX_SIZE,
  fingerprint: fingerprintOf({
    from: BASE_IMAGE.from,
    steps: BASE_IMAGE.steps,
    size: DEFAULT_SANDBOX_SIZE,
  }),
};

/**
 * What a template build makes, its steps with the build's own token, and the recipe's
 * fingerprint, which says whether a built template is still the recipe's.
 */
export const templateBuildOf = (
  templateRepository: TemplateRepository,
  recipeFiles: RecipeFiles,
) => {
  const recipeStepsWith = (gitAuthorization: GitAuthorization | null): Array<ImageStep> => [
    ...BASE_IMAGE.steps,
    ...repositoryStepsOf(templateRepository, recipeFiles, gitAuthorization),
  ];
  const stepsWith = (gitAuthorization: GitAuthorization | null): ReadonlyArray<ImageStep> => [
    ...recipeStepsWith(gitAuthorization),
    settleCheckoutStep,
  ];
  // Some providers fix a sandbox's size in its image, so a new size is a new template.
  const size = recipeSettingsOf(recipeFiles.sbxYaml).size ?? DEFAULT_SANDBOX_SIZE;
  // Without a token: every build has its own. Without the last step: a template from before it has
  // the same files and only starts slower, so it stays in use until its next build.
  const fingerprint = fingerprintOf({ from: BASE_IMAGE.from, steps: recipeStepsWith(null), size });
  return {
    from: ImageSource.PublicImage({ image: BASE_IMAGE.from }),
    stepsWith,
    size,
    fingerprint,
  };
};
