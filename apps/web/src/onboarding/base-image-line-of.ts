import { type ConnectionDetails, ImageStatuses } from "@sbx/contract";

/** What a connection's base image is doing, in a few words, for the step's row. */
export const baseImageLineOf = (connectionDetails: ConnectionDetails) => {
  if (connectionDetails.baseImageStatus === ImageStatuses.Failed) {
    return connectionDetails.baseImageError ?? "Setup failed";
  }
  if (connectionDetails.baseImageStatus === ImageStatuses.Built) return "Ready";
  return "Getting your account ready";
};
