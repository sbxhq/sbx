import {
  checkRecipe,
  ImageStatuses,
  type RecipeFileName,
  RecipeFileNames,
  type RecipeFiles,
  type RecipeIssue,
  recipePromptOf,
  type RepositoryDetails,
  type TemplateDetails,
} from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";

import { RecipeFileUnreadable, RecipeHasIssues } from "../errors.ts";
import { repositoryNamed } from "../repository/repositoryNamed.ts";
import { SbxClient } from "../SbxClient.ts";

const repositoryArgument = Argument.String("repository").pipe(
  Argument.withDescription("owner/name as on GitHub, its id, or a name only one repository has"),
);

const pathOf = (recipeFileName: RecipeFileName) => `.sbx/${recipeFileName}`;

const issueLineOf = (recipeIssue: RecipeIssue) =>
  `${pathOf(recipeIssue.file)}:${recipeIssue.line}: ${recipeIssue.message}`;

const readFailureOf = (platformError: PlatformError.PlatformError) => {
  if (platformError.reason._tag === "NotFound") return "there is no such file";
  return platformError.message;
};

/** `.sbx/Dockerfile` and `.sbx/sbx.yaml` in the current directory, refused while they have issues. */
const checkedRecipeFiles = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const read = (recipeFileName: RecipeFileName) =>
    fileSystem.readFileString(pathOf(recipeFileName)).pipe(
      Effect.mapError(
        (platformError) =>
          new RecipeFileUnreadable({
            path: pathOf(recipeFileName),
            reason: readFailureOf(platformError),
          }),
      ),
    );
  const [dockerfile, sbxYaml] = yield* Effect.all([
    read(RecipeFileNames.Dockerfile),
    read(RecipeFileNames.SbxYaml),
  ]);
  const recipeFiles: RecipeFiles = { dockerfile, sbxYaml };
  const issues = checkRecipe(recipeFiles);
  if (issues.length > 0) return yield* new RecipeHasIssues({ issueLines: issues.map(issueLineOf) });
  return recipeFiles;
});

const promptCommand = Command.make(
  "prompt",
  { repository: repositoryArgument },
  Effect.fn("recipe prompt")(function* ({ repository }) {
    const sbx = yield* SbxClient;
    const [repositories, serviceAccounts] = yield* Effect.all(
      [sbx.call(sbx.client.repository.list()), sbx.call(sbx.client.service.accounts())],
      { concurrency: "unbounded" },
    );
    const repositoryDetails = yield* repositoryNamed(repository, repositories);
    const repositoryRecipe = yield* sbx.call(
      sbx.client.repository.recipe({ params: { repositoryId: repositoryDetails.id } }),
    );
    yield* Console.log(
      recipePromptOf(
        repositoryDetails,
        repositoryRecipe,
        serviceAccounts.map(({ serviceId }) => serviceId),
        sbx.url.origin,
      ),
    );
  }),
).pipe(
  Command.withDescription(
    "Print a prompt for your coding agent to write the repository's recipe in your checkout",
  ),
  Command.withExamples([
    {
      command: 'claude "$(sbx recipe prompt acme/web)"',
      description: "Have Claude Code write the recipe of acme/web in its checkout",
    },
    {
      command: "sbx recipe prompt acme/web | pbcopy",
      description: "Copy the prompt, to paste into any agent",
    },
  ]),
  Command.provide(SbxClient.layer),
);

const checkCommand = Command.make(
  "check",
  {},
  Effect.fn("recipe check")(function* () {
    yield* checkedRecipeFiles;
    yield* Console.log("No issues in .sbx/Dockerfile and .sbx/sbx.yaml.");
  }),
).pipe(
  Command.withDescription(
    "Check .sbx/Dockerfile and .sbx/sbx.yaml by the rules sbx saves a recipe with",
  ),
);

const saveCommand = Command.make(
  "save",
  { repository: repositoryArgument },
  Effect.fn("recipe save")(function* ({ repository }) {
    const recipeFiles = yield* checkedRecipeFiles;
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    yield* sbx.call(
      sbx.client.repository.saveRecipe({
        params: { repositoryId: repositoryDetails.id },
        payload: recipeFiles,
      }),
    );
    const repositoryPage = repositoryPageOf(repositoryDetails, sbx.url);
    yield* Console.log(
      `Saved the recipe of ${repositoryDetails.owner}/${repositoryDetails.name}: ${repositoryPage.href}`,
    );
  }),
).pipe(
  Command.withDescription(
    "Save .sbx/Dockerfile and .sbx/sbx.yaml as the repository's recipe in sbx",
  ),
  Command.provide(SbxClient.layer),
);

const templateStateOf = (templateDetails: TemplateDetails) => {
  if (templateDetails.status === ImageStatuses.Building) return "building";
  if (templateDetails.status === ImageStatuses.Failed) {
    return `failed: ${templateDetails.error ?? "no reason given"}`;
  }
  return "built";
};

const templateLinesOf = (templateDetails: TemplateDetails, repositoryPage: URL) => {
  const templateLines: Array<string> = [];
  if (templateDetails.builtAt !== null) {
    const commit = templateDetails.builtCommit?.slice(0, 7) ?? "an unknown commit";
    templateLines.push(`Built ${templateDetails.builtAt.toLocaleString()} from ${commit}.`);
  }
  if (!templateDetails.upToDate) {
    templateLines.push(
      `The recipe changed since; build the template again from the repository's page: ${repositoryPage.href}`,
    );
  }
  if (templateDetails.behind) {
    templateLines.push(
      "The default branch has moved on since; Refresh on the repository's page catches it up.",
    );
  }
  return templateLines;
};

const repositoryPageOf = (repositoryDetails: RepositoryDetails, appUrl: URL) =>
  new URL(`/repositories/${repositoryDetails.id}`, appUrl);

const templateCommand = Command.make(
  "template",
  {
    repository: repositoryArgument,
    log: Flag.Boolean("log").pipe(
      Flag.withDescription("Also print the end of what its latest build printed"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("recipe template")(function* ({ repository, log }) {
    const sbx = yield* SbxClient;
    const [repositories, connections] = yield* Effect.all(
      [sbx.call(sbx.client.repository.list()), sbx.call(sbx.client.connection.list())],
      { concurrency: "unbounded" },
    );
    const repositoryDetails = yield* repositoryNamed(repository, repositories);
    const fullName = `${repositoryDetails.owner}/${repositoryDetails.name}`;
    const repositoryPage = repositoryPageOf(repositoryDetails, sbx.url);
    const params = { repositoryId: repositoryDetails.id };
    const templateDetails = yield* sbx.call(sbx.client.repository.template({ params }));
    if (templateDetails === null) {
      yield* Console.log(
        `${fullName} has no template yet; build it from the repository's page: ${repositoryPage.href}`,
      );
      return;
    }
    const providerName =
      connections.find((connectionDetails) => connectionDetails.id === templateDetails.connectionId)
        ?.providerName ?? templateDetails.connectionId;
    yield* Console.log(
      [
        `The template of ${fullName} on ${providerName}: ${templateStateOf(templateDetails)}`,
        ...templateLinesOf(templateDetails, repositoryPage),
      ].join("\n"),
    );
    if (!log) return;
    const templateLog = yield* sbx.call(sbx.client.repository.templateLog({ params }));
    yield* Console.log(`\n${templateLog.log}`);
  }),
).pipe(
  Command.withDescription(
    "Show whether the repository's template built from its recipe, and with --log what the build printed",
  ),
  Command.provide(SbxClient.layer),
);

export const recipeCommand = Command.make("recipe").pipe(
  Command.withDescription("A repository's recipe: how sbx builds and runs it"),
  Command.withSubcommands([promptCommand, checkCommand, saveCommand, templateCommand]),
);
