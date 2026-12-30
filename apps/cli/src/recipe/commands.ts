import {
  checkRecipe,
  ImageStatuses,
  type RecipeFileName,
  RecipeFileNames,
  type RecipeFiles,
  type RecipeIssue,
  recipePromptOf,
  recipeServiceGapsOf,
  recipeSchemaText,
  type TemplateDetails,
  fullNameOf,
} from "@sbx/contract";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";

import { RecipeFileUnreadable, RecipeHasIssues } from "../errors.ts";
import { repositoryArgument, repositoryNamed } from "../repository/repositoryNamed.ts";
import { repositoryPageOf } from "../repository/repositoryPageOf.ts";
import { SbxClient } from "../SbxClient.ts";
import { guideAccounts } from "../service/guideAccounts.ts";

const pathOf = (recipeFileName: RecipeFileName) => `.sbx/${recipeFileName}`;

const issueLineOf = (recipeIssue: RecipeIssue) =>
  `${pathOf(recipeIssue.file)}:${recipeIssue.line}: ${recipeIssue.message}`;

const readFailureOf = (platformError: PlatformError.PlatformError) => {
  if (Predicate.isTagged(platformError.reason, "NotFound")) return "there is no such file";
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
    const [repositories, accounts] = yield* Effect.all(
      [sbx.call(sbx.client.repository.list()), guideAccounts],
      { concurrency: "unbounded" },
    );
    const repositoryDetails = yield* repositoryNamed(repository, repositories);
    const repositoryRecipe = yield* sbx.call(
      sbx.client.repository.recipe({ params: { repositoryId: repositoryDetails.id } }),
    );
    yield* Console.log(
      recipePromptOf(repositoryDetails, repositoryRecipe, accounts, yield* sbx.organizationUrl),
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

const schemaCommand = Command.make(
  "schema",
  {},
  Effect.fn("recipe schema")(function* () {
    yield* Console.log(recipeSchemaText());
  }),
).pipe(Command.withDescription("Print the JSON Schema of .sbx/sbx.yaml"));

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
    const repositoryPage = repositoryPageOf(repositoryDetails, yield* sbx.organizationUrl);
    yield* Console.log(
      `Saved the recipe of ${fullNameOf(repositoryDetails)}: ${repositoryPage.href}`,
    );
    const gaps = recipeServiceGapsOf(recipeFiles.sbxYaml, yield* guideAccounts);
    if (gaps.length === 0) return;
    yield* Console.log(
      ["Before a sandbox can start:", ...gaps.map(({ message }) => `- ${message}`)].join("\n"),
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
      `The recipe changed since. Build the template again from the repository's page: ${repositoryPage.href}`,
    );
  }
  if (templateDetails.behind) {
    templateLines.push(
      "The default branch has moved on since. Run sbx recipe build --refresh to catch it up.",
    );
  }
  return templateLines;
};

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
    const fullName = fullNameOf(repositoryDetails);
    const repositoryPage = repositoryPageOf(repositoryDetails, yield* sbx.organizationUrl);
    const params = { repositoryId: repositoryDetails.id };
    const templateDetails = yield* sbx.call(sbx.client.repository.template({ params }));
    if (templateDetails === null) {
      yield* Console.log(
        `${fullName} has no template yet. Build it with: sbx recipe build ${fullName}`,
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

const buildCommand = Command.make(
  "build",
  {
    repository: repositoryArgument,
    refresh: Flag.Boolean("refresh").pipe(
      Flag.withDescription(
        "Only catch the template up to the default branch's newest commit, as Refresh on its page does",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("recipe build")(function* ({ repository, refresh }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const params = { repositoryId: repositoryDetails.id };
    let build = sbx.client.repository.buildTemplate({ params });
    if (refresh) build = sbx.client.repository.refreshTemplate({ params });
    const templateDetails = yield* sbx.call(build);
    yield* Console.log(
      `The template of ${fullNameOf(repositoryDetails)}: ${templateStateOf(templateDetails)}`,
    );
    yield* Console.log(`Watch the build: sbx recipe template ${repository} --log`);
  }),
).pipe(
  Command.withDescription("Build the repository's template from its saved recipe"),
  Command.provide(SbxClient.layer),
);

export const recipeCommand = Command.make("recipe").pipe(
  Command.withDescription("A repository's recipe: how sbx builds and runs it"),
  Command.withSubcommands([
    promptCommand,
    schemaCommand,
    checkCommand,
    saveCommand,
    templateCommand,
    buildCommand,
  ]),
);
