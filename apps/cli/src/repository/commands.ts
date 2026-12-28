import {
  type ConnectionDetails,
  type ConnectionId,
  type GitHubRepositoryMatch,
  PreviewAccesses,
  PullRequestSandboxSettings,
  fullNameOf,
} from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  GitHubRepositoryNotAddable,
  GitHubRepositoryUnreachable,
  NoSuchConnection,
} from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";
import { textTable } from "../textTable.ts";
import { repositoryNamed } from "./repositoryNamed.ts";
import { repositoryPageOf } from "./repositoryPageOf.ts";

/** Why GitHub's answer can't be added, as the web app's picker says it. */
const refusalOf = (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
  if (!gitHubRepositoryMatch.private) return null;
  if (gitHubRepositoryMatch.installationId === null) {
    return `Install sbx's GitHub App on ${gitHubRepositoryMatch.owner} first.`;
  }
  if (!gitHubRepositoryMatch.canPush) return "You need push access to add a private repository.";
  return null;
};

const connectionNamed = (connectionName: string, connections: ReadonlyArray<ConnectionDetails>) => {
  const named = connections.find(
    (connectionDetails) =>
      connectionDetails.id === connectionName ||
      connectionDetails.providerId === connectionName.toLowerCase(),
  );
  if (named === undefined) return Effect.fail(new NoSuchConnection({ connectionName }));
  return Effect.succeed(named);
};

const addCommand = Command.make(
  "add",
  {
    repository: Argument.String("repository").pipe(
      Argument.withDescription("owner/name or the GitHub URL of a repository"),
    ),
    connection: Flag.String("connection").pipe(
      Flag.withDescription(
        "The connection its sandboxes run on, by provider id or connection id, or the first one when left out",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("repository add")(function* ({ repository, connection }) {
    const sbx = yield* SbxClient;
    const [matches, connections] = yield* Effect.all(
      [
        sbx.call(sbx.client.github.searchGitHubRepositories({ query: { query: repository } })),
        sbx.call(sbx.client.connection.list()),
      ],
      { concurrency: "unbounded" },
    );
    const wanted = repository
      .replace(/^https?:\/\/github\.com\//u, "")
      .replace(/\.git$/u, "")
      .replace(/\/$/u, "")
      .toLowerCase();
    const match = matches.find(
      (gitHubRepositoryMatch) => fullNameOf(gitHubRepositoryMatch).toLowerCase() === wanted,
    );
    if (match === undefined) {
      return yield* new GitHubRepositoryUnreachable({ repositoryName: repository });
    }
    const refusal = refusalOf(match);
    if (refusal !== null) return yield* new GitHubRepositoryNotAddable({ reason: refusal });
    let connectionId = connections[0]?.id ?? null;
    if (Option.isSome(connection)) {
      connectionId = (yield* connectionNamed(connection.value, connections)).id;
    }
    const repositoryDetails = yield* sbx.call(
      sbx.client.repository.add({
        payload: { owner: match.owner, name: match.name, connectionId },
      }),
    );
    const fullName = fullNameOf(repositoryDetails);
    yield* Console.log(
      `Added ${fullName}: ${repositoryPageOf(repositoryDetails, yield* sbx.organizationUrl).href}`,
    );
    if (connectionId === null) {
      yield* Console.log(
        "It has no connection yet, so it can't start sandboxes. Connect a provider in the web app first.",
      );
      return;
    }
    yield* Console.log(`Next: sbx recipe prompt ${fullName}`);
  }),
).pipe(
  Command.withDescription("Add a repository from GitHub to the organization"),
  Command.provide(SbxClient.layer),
);

const repositoryArgument = Argument.String("repository").pipe(
  Argument.withDescription("owner/name as on GitHub, its id, or a name only one repository has"),
);

const listCommand = Command.make(
  "list",
  {},
  Effect.fn("repository list")(function* () {
    const sbx = yield* SbxClient;
    const [repositories, connections] = yield* Effect.all(
      [sbx.call(sbx.client.repository.list()), sbx.call(sbx.client.connection.list())],
      { concurrency: "unbounded" },
    );
    if (repositories.length === 0) {
      yield* Console.log("No repositories. Add one with: sbx repository add owner/name");
      return;
    }
    const connectionNameOf = (connectionId: ConnectionId | null) =>
      connections.find((connectionDetails) => connectionDetails.id === connectionId)
        ?.providerName ?? "none";
    yield* Console.log(
      textTable([
        ["REPOSITORY", "CONNECTION", "PREVIEWS", "PULL REQUEST SANDBOXES"],
        ...repositories.map((repositoryDetails) => [
          fullNameOf(repositoryDetails),
          connectionNameOf(repositoryDetails.connectionId),
          repositoryDetails.previewAccess,
          repositoryDetails.pullRequestSandboxes,
        ]),
      ]),
    );
  }),
).pipe(
  Command.withDescription("List the organization's repositories and their settings"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const setCommand = Command.make(
  "set",
  {
    repository: repositoryArgument,
    connection: Flag.String("connection").pipe(
      Flag.withDescription(
        "The connection its sandboxes run on, by provider id or connection id, or none",
      ),
      Flag.optional,
    ),
    previewAccess: Flag.Literals("preview-access", Object.values(PreviewAccesses)).pipe(
      Flag.withDescription("Who opens its previews: anyone with the link, or members only"),
      Flag.optional,
    ),
    pullRequestSandboxes: Flag.Literals(
      "pull-request-sandboxes",
      Object.values(PullRequestSandboxSettings),
    ).pipe(Flag.withDescription("Which of its open pull requests get a sandbox"), Flag.optional),
  },
  Effect.fn("repository set")(function* ({
    repository,
    connection,
    previewAccess,
    pullRequestSandboxes,
  }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const params = { repositoryId: repositoryDetails.id };
    const fullName = fullNameOf(repositoryDetails);
    if (Option.isSome(connection)) {
      let connectionId: ConnectionId | null = null;
      if (connection.value !== "none") {
        const connections = yield* sbx.call(sbx.client.connection.list());
        connectionId = (yield* connectionNamed(connection.value, connections)).id;
      }
      yield* sbx.call(
        sbx.client.repository.changeConnection({ params, payload: { connectionId } }),
      );
      if (connectionId === null) {
        yield* Console.log(
          `${fullName} has no provider now. It can't start sandboxes until you pick one.`,
        );
      } else {
        yield* Console.log(`${fullName} runs on ${connection.value} now.`);
      }
    }
    if (Option.isSome(previewAccess)) {
      yield* sbx.call(
        sbx.client.repository.changePreviewAccess({
          params,
          payload: { previewAccess: previewAccess.value },
        }),
      );
      yield* Console.log(`Previews of ${fullName}: ${previewAccess.value}.`);
    }
    if (Option.isSome(pullRequestSandboxes)) {
      yield* sbx.call(
        sbx.client.repository.changePullRequestSandboxes({
          params,
          payload: { pullRequestSandboxes: pullRequestSandboxes.value },
        }),
      );
      yield* Console.log(`Pull request sandboxes of ${fullName}: ${pullRequestSandboxes.value}.`);
    }
    if (
      Option.isNone(connection) &&
      Option.isNone(previewAccess) &&
      Option.isNone(pullRequestSandboxes)
    ) {
      yield* Console.log(
        "Nothing changed. Add --connection, --preview-access or --pull-request-sandboxes.",
      );
    }
  }),
).pipe(
  Command.withDescription(
    "Change a repository's connection, preview access or pull request sandboxes",
  ),
  Command.provide(SbxClient.layer),
);

const removeCommand = Command.make(
  "remove",
  {
    repository: repositoryArgument,
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Remove it. Without this flag nothing is removed"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("repository remove")(function* ({ repository, yes }) {
    const sbx = yield* SbxClient;
    const repositoryDetails = yield* repositoryNamed(
      repository,
      yield* sbx.call(sbx.client.repository.list()),
    );
    const fullName = fullNameOf(repositoryDetails);
    if (!yes) {
      yield* Console.log(
        `This deletes ${fullName} from sbx, with its recipe, template and environment variables. Add --yes to do it.`,
      );
      return;
    }
    yield* sbx.call(
      sbx.client.repository.remove({ params: { repositoryId: repositoryDetails.id } }),
    );
    yield* Console.log(`Removed ${fullName}.`);
  }),
).pipe(
  Command.withDescription("Remove a repository from the organization. Its sandboxes go first"),
  Command.provide(SbxClient.layer),
);

export const repositoryCommand = Command.make("repository").pipe(
  Command.withDescription("The organization's repositories"),
  Command.withSubcommands([listCommand, addCommand, setCommand, removeCommand]),
);
