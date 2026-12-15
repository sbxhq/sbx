import {
  dotenvVariablesOf,
  RepositoryVariableDetails,
  RepositoryVariableType,
  RepositoryVariableTypes,
} from "@sbx/contract";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import { DotenvHasIssue, DotenvUnreadable, VariableValueMissing } from "../errors.ts";
import { repositoryNamed } from "../repository/repositoryNamed.ts";
import { SbxClient } from "../SbxClient.ts";
import { textTable } from "../textTable.ts";

const encodeVariables = Schema.encodeSync(
  Schema.toCodecJson(Schema.Array(RepositoryVariableDetails)),
);

const repositoryArgument = Argument.String("repository").pipe(
  Argument.withDescription("owner/name as on GitHub, its id, or a name only one repository has"),
);

const nameArgument = Argument.String("name").pipe(
  Argument.withDescription("The variable's name, as the app reads it from its env"),
);

const typeFlag = Flag.Literals("type", RepositoryVariableType.literals).pipe(
  Flag.withDescription(
    "config: members can read it back; secret: nobody can after saving, sandboxes still get it",
  ),
  Flag.withDefault(RepositoryVariableTypes.Secret),
);

const valueOf = (repositoryVariableDetails: RepositoryVariableDetails) => {
  if (repositoryVariableDetails.valueMissing) return "not set: set it again";
  return repositoryVariableDetails.value ?? "secret";
};

const listCommand = Command.make(
  "list",
  {
    repository: repositoryArgument,
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the API's answer as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("env list")(function* ({ repository, json }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const repositoryVariables = yield* sbx.call(
      sbx.client.repositoryVariable.repositoryVariables({
        params: { repositoryId: repositoryDetails.id },
      }),
    );
    if (json) {
      yield* Console.log(JSON.stringify(encodeVariables(repositoryVariables), null, 2));
      return;
    }
    if (repositoryVariables.length === 0) {
      yield* Console.log(
        `No variables. sbx env set ${repository} <NAME> adds one; sbx env import ${repository} .env adds a file's.`,
      );
      return;
    }
    yield* Console.log(
      textTable([
        ["NAME", "VALUE", "UPDATED"],
        ...repositoryVariables.map((repositoryVariable) => [
          repositoryVariable.name,
          valueOf(repositoryVariable),
          repositoryVariable.updatedAt.toLocaleString(),
        ]),
      ]),
    );
  }),
).pipe(
  Command.withDescription("List a repository's variables; secret values aren't shown"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const readValue = Effect.fn("readValue")(function* (
  name: string,
  repositoryVariableType: RepositoryVariableType,
) {
  const stdio = yield* Stdio.Stdio;
  if (!(yield* stdio.stdinIsTerminal)) {
    return (yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)).replace(/\r?\n$/u, "");
  }
  if (repositoryVariableType === RepositoryVariableTypes.Config) {
    return yield* Prompt.run(Prompt.String({ message: name }));
  }
  return Redacted.value(yield* Prompt.run(Prompt.Password({ message: name })));
});

const setCommand = Command.make(
  "set",
  { repository: repositoryArgument, name: nameArgument, type: typeFlag },
  Effect.fn("env set")(function* ({ repository, name, type }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const value = yield* readValue(name, type);
    if (value === "") return yield* new VariableValueMissing({ variableName: name });
    const repositoryVariable = yield* sbx.call(
      sbx.client.repositoryVariable.setRepositoryVariable({
        params: { repositoryId: repositoryDetails.id, name },
        payload: { value: Redacted.make(value), type },
      }),
    );
    yield* Console.log(
      `Set ${repositoryVariable.name}. Sandboxes get it when they next start or restart.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Add or replace a variable every sandbox of the repository gets: type the value, or pipe it in",
  ),
  Command.provide(SbxClient.layer),
);

const importCommand = Command.make(
  "import",
  {
    repository: repositoryArgument,
    path: Argument.String("file").pipe(Argument.withDescription("A dotenv file: NAME=value lines")),
    type: typeFlag,
  },
  Effect.fn("env import")(function* ({ repository, path, type }) {
    const sbx = yield* SbxClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const dotenv = yield* fileSystem
      .readFileString(path)
      .pipe(
        Effect.mapError(
          (platformError) => new DotenvUnreadable({ path, reason: platformError.message }),
        ),
      );
    const dotenvVariables = dotenvVariablesOf(dotenv);
    if (Result.isFailure(dotenvVariables)) {
      const { line, message } = dotenvVariables.failure;
      return yield* new DotenvHasIssue({ path, line, reason: message });
    }
    if (dotenvVariables.success.length === 0) {
      yield* Console.log(`${path} sets no variables.`);
      return;
    }
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const repositoryVariables = yield* sbx.call(
      sbx.client.repositoryVariable.importRepositoryVariables({
        params: { repositoryId: repositoryDetails.id },
        payload: {
          variables: dotenvVariables.success.map(({ name, value }) => ({
            name,
            value: Redacted.make(value),
          })),
          type,
        },
      }),
    );
    yield* Console.log(
      `Set ${repositoryVariables.map(({ name }) => name).join(", ")}. Sandboxes get them when they next start or restart.`,
    );
  }),
).pipe(
  Command.withDescription("Add or replace every variable a dotenv file sets"),
  Command.provide(SbxClient.layer),
);

const removeCommand = Command.make(
  "remove",
  { repository: repositoryArgument, name: nameArgument },
  Effect.fn("env remove")(function* ({ repository, name }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    yield* sbx.call(
      sbx.client.repositoryVariable.removeRepositoryVariable({
        params: { repositoryId: repositoryDetails.id, name },
      }),
    );
    yield* Console.log(`Removed ${name}. Running sandboxes keep it until they restart.`);
  }),
).pipe(
  Command.withDescription("Remove a variable from the repository"),
  Command.withAlias("rm"),
  Command.provide(SbxClient.layer),
);

export const envCommand = Command.make("env").pipe(
  Command.withDescription(
    "A repository's variables: env every one of its sandboxes gets, like a Vercel project's",
  ),
  Command.withSubcommands([listCommand, setCommand, importCommand, removeCommand]),
);
