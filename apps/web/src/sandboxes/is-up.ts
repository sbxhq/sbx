import { type SandboxDetails, SandboxStatuses } from "@sbx/contract";

/** Whether its app is up, or it runs without a check that could tell. */
export const isUp = (sandboxDetails: SandboxDetails) =>
  sandboxDetails.status === SandboxStatuses.Ready ||
  sandboxDetails.status === SandboxStatuses.Unverified;
