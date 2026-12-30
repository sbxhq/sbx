import { type RepositoryDetails, fullNameOf } from "@sbx/contract";
import { CliError, Prompt, TerminalCapabilities } from "effect/cli";
import * as Effect from "effect/Effect";

import { NoRepositories } from "../errors.ts";

/** Asks which repository a command left out, or fails as a required argument does without a terminal. */
export const pickRepository = Effect.fnUntraced(function* (
  repositories: ReadonlyArray<RepositoryDetails>,
  commandPath: ReadonlyArray<string>,
) {
  const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
  if (!canPrompt) {
    return yield* new CliError.ShowHelp({
      commandPath,
      errors: [new CliError.MissingArgument({ argument: "repository" })],
    });
  }
  if (repositories.length === 0) return yield* new NoRepositories();
  return yield* Prompt.run(
    Prompt.AutoComplete({
      message: "Repository",
      choices: repositories.map((repositoryDetails) => ({
        title: fullNameOf(repositoryDetails),
        value: repositoryDetails,
      })),
    }),
  );
});
