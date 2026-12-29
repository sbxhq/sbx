import {
  ProviderMissing,
  type SandboxDetails,
  type SandboxStatus,
  SandboxStatuses,
} from "@sbx/contract";
import * as Schema from "effect/Schema";

import { duration } from "../shared/relative-time.ts";

export type Tone = "success" | "progress" | "warning" | "idle" | "danger";

/** Nothing checks the app inside a VM yet, so a VM whose app is starting reads as running. */
const STATUS: { readonly [Status in SandboxStatus]: { label: string; tone: Tone } } = {
  [SandboxStatuses.Creating]: { label: "Starting", tone: "progress" },
  [SandboxStatuses.Starting]: { label: "Starting", tone: "progress" },
  [SandboxStatuses.Ready]: { label: "Running", tone: "success" },
  [SandboxStatuses.Unverified]: { label: "Running", tone: "success" },
  // The VM still runs, which a bare "failed" would hide.
  [SandboxStatuses.ApplicationStopped]: { label: "App stopped", tone: "warning" },
  [SandboxStatuses.ApplicationFailed]: { label: "App failed", tone: "danger" },
  [SandboxStatuses.Unprepared]: { label: "Setup failed", tone: "danger" },
  [SandboxStatuses.Restarting]: { label: "Restarting", tone: "progress" },
  [SandboxStatuses.Updating]: { label: "Updating", tone: "progress" },
  [SandboxStatuses.Pausing]: { label: "Pausing", tone: "progress" },
  [SandboxStatuses.Paused]: { label: "Paused", tone: "idle" },
  [SandboxStatuses.Resuming]: { label: "Waking up", tone: "progress" },
  [SandboxStatuses.Failed]: { label: "Failed", tone: "danger" },
  [SandboxStatuses.Deleting]: { label: "Deleting", tone: "progress" },
};

/** What went wrong, in the words sbx or the app gave. */
const problemOf = (sandboxDetails: SandboxDetails) => {
  if (sandboxDetails.applicationDetail !== null) return sandboxDetails.applicationDetail;
  if (sandboxDetails.stateDetail === null) return null;
  if (Schema.is(ProviderMissing)(sandboxDetails.stateDetail))
    return "The VM is gone at the provider.";
  return sandboxDetails.stateDetail.message;
};

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** The status word, its dot, one short line under it, and the whole of what went wrong. */
export const sandboxStatusOf = (sandboxDetails: SandboxDetails, now: number) => {
  const status = STATUS[sandboxDetails.status];
  const problem = problemOf(sandboxDetails);
  let detail = "";
  if (status.tone === "success") detail = `for ${duration(sandboxDetails.createdAt, now)}`;
  if (sandboxDetails.pausesAt !== null && status.tone === "success")
    detail = `Pauses at ${timeFormat.format(sandboxDetails.pausesAt)} if unused`;
  if (problem !== null) detail = problem.split("\n")[0] ?? "";
  return { ...status, detail, problem };
};
