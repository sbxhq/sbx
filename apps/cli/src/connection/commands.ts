import { ConnectionDetails, ImageStatuses } from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NoSuchConnection } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";
import { textTable } from "../textTable.ts";

const encodeConnections = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(Schema.Array(ConnectionDetails)), { space: 2 }),
);

const baseImageOf = (connectionDetails: ConnectionDetails) => {
  if (connectionDetails.baseImageStatus === null) return "not built";
  if (connectionDetails.baseImageStatus === ImageStatuses.Building) return "building";
  if (connectionDetails.baseImageStatus === ImageStatuses.Failed) {
    return `failed: ${connectionDetails.baseImageError ?? "no reason given"}`;
  }
  if (connectionDetails.baseImageBuiltAt === null) return "built";
  const built = `built ${connectionDetails.baseImageBuiltAt.toLocaleString()}`;
  if (connectionDetails.baseImageBehind) return `${built}, out of date`;
  return built;
};

const listCommand = Command.make(
  "list",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the API's answer as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("connection list")(function* ({ json }) {
    const sbx = yield* SbxClient;
    const connections = yield* sbx.call(sbx.client.connection.list());
    if (json) {
      yield* Console.log(encodeConnections(connections));
      return;
    }
    if (connections.length === 0) {
      yield* Console.log(
        `No connections. Add one under Settings → Providers: ${yield* sbx.organizationUrl}/settings/providers`,
      );
      return;
    }
    yield* Console.log(
      textTable([
        ["CONNECTION", "PROVIDER", "KEY", "BASE IMAGE"],
        ...connections.map((connectionDetails) => [
          connectionDetails.id,
          connectionDetails.providerName,
          connectionDetails.keyStatus,
          baseImageOf(connectionDetails),
        ]),
      ]),
    );
  }),
).pipe(
  Command.withDescription("List the organization's connections, with their keys and base images"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const buildImageCommand = Command.make(
  "build-image",
  {
    connectionName: Argument.String("connection").pipe(
      Argument.withDescription("Its id, or the provider it is for"),
    ),
  },
  Effect.fn("connection build-image")(function* ({ connectionName }) {
    const sbx = yield* SbxClient;
    const connections = yield* sbx.call(sbx.client.connection.list());
    const namedConnection = connections.find(
      (connectionDetails) =>
        connectionDetails.id === connectionName ||
        connectionDetails.providerId === connectionName.toLowerCase(),
    );
    if (namedConnection === undefined) return yield* new NoSuchConnection({ connectionName });
    const connectionDetails = yield* sbx.call(
      sbx.client.connection.buildBaseImage({ params: { connectionId: namedConnection.id } }),
    );
    yield* Console.log(
      `Building ${connectionDetails.providerName}'s base image. Run sbx connection list to see when it is built.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Build a connection's base image again, with the steps this server has now",
  ),
  Command.provide(SbxClient.layer),
);

export const connectionCommand = Command.make("connection").pipe(
  Command.withDescription("The organization's connections: the providers its sandboxes run on"),
  Command.withSubcommands([listCommand, buildImageCommand]),
);
