import * as Schema from "effect/Schema";

import type { SandboxDetails } from "./SandboxApi.ts";
import { type SandboxStatus, SandboxStatuses, StartStep } from "./states.ts";

/** The step a start is at, since when, and in the machine step how much of the VM's files are in. */
export const StartProgress = Schema.Struct({
  step: StartStep,
  since: Schema.Date,
  /** None when the provider doesn't say. */
  copiedPercent: Schema.NullOr(Schema.Int),
});
export type StartProgress = typeof StartProgress.Type;

/** What a start does beyond its step's name, in a few words; none when there is nothing to add. */
export const startDetailOf = (startProgress: StartProgress | null) => {
  if (startProgress === null || startProgress.step !== "machine") return null;
  if (startProgress.copiedPercent === null) return null;
  return `Copying files, ${startProgress.copiedPercent}%`;
};

/** Where a start is: its step, and what it does in it, "machine (copying files, 62%)". */
export const startWordsOf = (startProgress: StartProgress) => {
  const startDetail = startDetailOf(startProgress);
  if (startDetail === null) return startProgress.step;
  return `${startProgress.step} (${startDetail.toLowerCase()})`;
};

const FAILED_STEPS: { readonly [Step in StartStep]: string } = {
  machine: "The machine didn't start",
  repository: "The repository's checkout failed",
  services: "A service failed",
  setup: "Setup failed",
  app: "The app didn't start",
};

const isFailedStatus = (sandboxStatus: SandboxStatus) =>
  Schema.is(
    Schema.Literals([
      SandboxStatuses.Failed,
      SandboxStatuses.Unprepared,
      SandboxStatuses.ApplicationFailed,
    ]),
  )(sandboxStatus);

/** Which step of its start a sandbox failed at, as a sentence; none when it didn't fail at one. */
export const failedStepOf = ({
  status,
  startProgress,
}: Pick<SandboxDetails, "status" | "startProgress">) => {
  if (startProgress === null || !isFailedStatus(status)) return null;
  return FAILED_STEPS[startProgress.step];
};
