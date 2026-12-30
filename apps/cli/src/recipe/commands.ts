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
  type RepositoryDetails,
} from "@sbx/contract";
import { Command, Flag } from "effect/cli";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";

import {
  RecipeFileUnreadable,
  RecipeHasIssues,
  RequestRefused,
  TemplateNotBuilt,
} from "../errors.ts";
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

/** What marks a step's line in a build's log, on every provider whose builds sbx runs step by step. */
const STEP_MARK = "▸ ";

const LOG_LINE_CHARACTERS = 100;

const shortened = (logLine: string) => {
  if (logLine.length <= LOG_LINE_CHARACTERS) return logLine;
  return `${logLine.slice(0, LOG_LINE_CHARACTERS)}…`;
};

/** The step a build is at; none where its log marks no steps, or a long output pushed it out. */
const buildStepOf = (log: string) => {
  const stepLine = log.split("\n").findLast((logLine) => logLine.startsWith(STEP_MARK));
  if (stepLine === undefined) return null;
  return shortened(stepLine.slice(STEP_MARK.length));
};

const lastLineOf = (log: string) => shortened(log.trimEnd().split("\n").at(-1) ?? "");

/** How long a build has run, and the step it is at. */
const buildProgressOf = Effect.fnUntraced(function* (startedAt: Date, log: string) {
  const minutes = Math.floor(
    Duration.toMinutes((yield* Clock.currentTimeMillis) - startedAt.getTime()),
  );
  let progress = `Started ${minutes} min ago.`;
  if (minutes < 1) progress = "Started just now.";
  const now = buildStepOf(log) ?? lastLineOf(log);
  if (now === "") return progress;
  return `${progress} Now at: ${now}`;
});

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
    const state = `The template of ${fullName} on ${providerName}: ${templateStateOf(templateDetails)}`;
    const building = templateDetails.status === ImageStatuses.Building;
    if (!building) {
      yield* Console.log([state, ...templateLinesOf(templateDetails, repositoryPage)].join("\n"));
    }
    if (!building && !log) return;
    const templateLog = yield* sbx.call(sbx.client.repository.templateLog({ params }));
    if (building) {
      yield* Console.log(
        `${state}\n${yield* buildProgressOf(templateDetails.startedAt, templateLog.log)}`,
      );
    }
    if (log) yield* Console.log(`\n${templateLog.log}`);
  }),
).pipe(
  Command.withDescription(
    "Show whether the repository's template built from its recipe, and with --log what the build printed",
  ),
  Command.provide(SbxClient.layer),
);

const WAIT_INTERVAL = Duration.seconds(5);

/** Past the hour a build may take at the provider, with its queue and its snapshot on top. */
const BUILD_PATIENCE = Duration.minutes(75);

/** How many of the log's last lines a failed build shows. */
const FAILED_LOG_LINES = 30;

/**
 * Watches a template's build until it ends, printing each step it gets to. Fails with why and the
 * end of the log when it doesn't build.
 */
const waitUntilBuilt = Effect.fnUntraced(function* (repositoryDetails: RepositoryDetails) {
  const sbx = yield* SbxClient;
  const fullName = fullNameOf(repositoryDetails);
  const params = { repositoryId: repositoryDetails.id };
  const readTemplate = Effect.gen(function* () {
    const templateDetails = yield* sbx.call(sbx.client.repository.template({ params }));
    if (templateDetails !== null) return templateDetails;
    return yield* new RequestRefused({
      reason: `${fullName} moved to another connection, where it has no template yet.`,
    });
  });
  const readLog = sbx
    .call(sbx.client.repository.templateLog({ params }))
    .pipe(Effect.map((templateLog) => templateLog.log));
  const wholeLog = `The whole log: sbx recipe template ${fullName} --log`;
  let templateDetails = yield* readTemplate;
  let printed = "";
  let marksSteps = false;
  while (templateDetails.status === ImageStatuses.Building) {
    const log = yield* readLog;
    const buildStep = buildStepOf(log);
    marksSteps ||= buildStep !== null;
    let progress = buildStep ?? printed;
    if (!marksSteps) progress = lastLineOf(log);
    if (progress !== printed) yield* Console.log(progress);
    printed = progress;
    const buildingFor = (yield* Clock.currentTimeMillis) - templateDetails.startedAt.getTime();
    if (buildingFor > Duration.toMillis(BUILD_PATIENCE)) {
      return yield* new TemplateNotBuilt({
        outcome: `The template of ${fullName} is still building after ${Duration.toMinutes(BUILD_PATIENCE)} minutes.`,
        logEnd: "",
        nextStep: wholeLog,
      });
    }
    yield* Effect.sleep(WAIT_INTERVAL);
    templateDetails = yield* readTemplate;
  }
  if (templateDetails.status === ImageStatuses.Failed) {
    const logLines = (yield* readLog).trimEnd().split("\n");
    return yield* new TemplateNotBuilt({
      outcome: `The template of ${fullName}: ${templateStateOf(templateDetails)}`,
      logEnd: logLines.slice(-FAILED_LOG_LINES).join("\n"),
      nextStep: wholeLog,
    });
  }
  if (!templateDetails.upToDate) {
    return yield* new TemplateNotBuilt({
      outcome: `The template of ${fullName} built, but the recipe changed since it began.`,
      logEnd: "",
      nextStep: `Build it again: sbx recipe build ${fullName} --wait`,
    });
  }
  yield* Console.log(`The template of ${fullName}: built`);
});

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
    wait: Flag.Boolean("wait").pipe(
      Flag.withDescription(
        "Wait until it is built, also when it is building already, and fail with why if it doesn't build",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("recipe build")(function* ({ repository, refresh, wait }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const params = { repositoryId: repositoryDetails.id };
    let build = sbx.client.repository.buildTemplate({ params });
    if (refresh) build = sbx.client.repository.refreshTemplate({ params });
    if (wait) {
      yield* sbx.call(build.pipe(Effect.catchTag("TemplateBuilding", () => Effect.void)));
      yield* Console.log(`The template of ${fullNameOf(repositoryDetails)}: building`);
      return yield* waitUntilBuilt(repositoryDetails);
    }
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
