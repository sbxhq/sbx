import { SandboxDetails } from "@sbx/contract";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SbxClient } from "../SbxClient.ts";
import { forwardCommand, logsCommand, openCommand, sshCommand } from "../ssh/commands.ts";
import { SshConfig } from "../ssh/SshConfig.ts";
import { textTable } from "../textTable.ts";
import { listSandboxes } from "./listSandboxes.ts";

const encodeSandboxes = Schema.encodeSync(Schema.toCodecJson(Schema.Array(SandboxDetails)));

const listCommand = Command.make(
  "list",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the API's answer as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("sandbox list")(function* ({ json }) {
    const sbx = yield* SbxClient;
    const [{ sandboxes, sandboxesToEnter }, repositories] = yield* Effect.all(
      [listSandboxes(sbx), sbx.call(sbx.client.repository.list())],
      { concurrency: "unbounded" },
    );
    yield* (yield* SshConfig).refresh(sandboxesToEnter);
    if (json) {
      yield* Console.log(JSON.stringify(encodeSandboxes(sandboxes), null, 2));
      return;
    }
    if (sandboxes.length === 0) {
      yield* Console.log("No sandboxes.");
      return;
    }
    const repositoryNames = new Map(
      repositories.map((repository) => [repository.id, `${repository.owner}/${repository.name}`]),
    );
    const sandboxTable = [
      ["SANDBOX", "SSH HOST", "REPOSITORY", "BRANCH", "STATUS", "CREATED"],
      ...sandboxes.map((sandbox) => [
        sandbox.id,
        sandbox.sshHost,
        repositoryNames.get(sandbox.repositoryId) ?? sandbox.repositoryId,
        sandbox.branch,
        sandbox.status,
        sandbox.createdAt.toLocaleString(),
      ]),
    ];
    yield* Console.log(textTable(sandboxTable));
  }),
).pipe(
  Command.withDescription("List the organization's sandboxes"),
  Command.withAlias("ls"),
  Command.provide(Layer.mergeAll(SbxClient.layer, SshConfig.layer)),
);

export const sandboxCommand = Command.make("sandbox").pipe(
  Command.withDescription("The organization's sandboxes"),
  Command.withSubcommands([listCommand, sshCommand, forwardCommand, logsCommand, openCommand]),
);
