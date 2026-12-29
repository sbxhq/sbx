import { type ConnectionDetails, ImageStatuses } from "@sbx/contract";

/** What a connection's base image is doing, in one short line for the step's row. */
export const baseImageLineOf = (connectionDetails: ConnectionDetails) => {
  const { baseImageStatus } = connectionDetails;
  if (baseImageStatus === ImageStatuses.Built) return "Connected";
  if (baseImageStatus === ImageStatuses.Building)
    return "Creating a base template. You can continue.";
  if (baseImageStatus === ImageStatuses.Failed) return "Setup failed";
  return "No base template yet";
};
