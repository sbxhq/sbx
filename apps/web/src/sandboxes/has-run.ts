import { type SandboxDetails, SandboxStatuses } from "@sbx/contract";

import { isUp } from "./is-up.ts";

/** Whether it came up at least once: it is up, or it was put to sleep since. */
export const hasRun = (sandboxDetails: SandboxDetails) =>
  isUp(sandboxDetails) ||
  sandboxDetails.status === SandboxStatuses.Pausing ||
  sandboxDetails.status === SandboxStatuses.Paused ||
  sandboxDetails.status === SandboxStatuses.Resuming;
