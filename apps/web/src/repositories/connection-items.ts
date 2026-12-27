import { ConnectionId } from "@sbx/contract";
import * as Schema from "effect/Schema";

/** The select's value for a repository that runs on no connection yet. */
export const NOT_CONNECTED = "none";

const isConnectionId = Schema.is(ConnectionId);

/** The connection a select's value names, or none for `NOT_CONNECTED`. */
export const connectionIdOf = (value: string) => {
  if (isConnectionId(value)) return value;
  return null;
};
