import { type ConnectionDetails, ConnectionId } from "@sbx/contract";
import * as Schema from "effect/Schema";

/** The select's value for a repository that runs on no connection yet. */
export const NOT_CONNECTED = "none";

/** A select's items for where a repository runs: not connected, or one of the connections. */
export const connectionItemsOf = (connections: ReadonlyArray<ConnectionDetails> | undefined) => [
  { value: NOT_CONNECTED, label: "Not connected yet" },
  ...(connections ?? []).map((organizationConnection) => ({
    value: organizationConnection.id,
    label: organizationConnection.providerName,
  })),
];

const isConnectionId = Schema.is(ConnectionId);

/** The connection a select's value names, or none for `NOT_CONNECTED`. */
export const connectionIdOf = (value: string) => {
  if (isConnectionId(value)) return value;
  return null;
};
