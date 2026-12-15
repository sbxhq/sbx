import type { AgentJob } from "@sbx/contract";
import type * as Config from "effect/Config";
import * as Data from "effect/Data";
import type { ChildProcess } from "effect/process";
import type * as Redacted from "effect/Redacted";

export type ControllerSignal = Data.TaggedEnum<{
  Connected: {};
  Refused: { readonly reason: string };
}>;
export const ControllerSignal = Data.taggedEnum<ControllerSignal>();

export type DispatchAnswer = Data.TaggedEnum<{
  Done: { readonly message: string };
  Refused: { readonly message: string };
  Unreachable: { readonly message: string };
}>;
export const DispatchAnswer = Data.taggedEnum<DispatchAnswer>();

export interface DispatchOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface ControllerLaunch {
  readonly key: Redacted.Redacted;
  readonly home: string;
  readonly dispatchProgram: string;
  /** What `sbx-dispatch` needs to know whose job it is; the controller passes it on. */
  readonly env: Readonly<Record<string, string>>;
}

export interface VendorController {
  readonly command: (controllerLaunch: ControllerLaunch) => ChildProcess.Command;
  readonly signalOf: (line: string) => ControllerSignal | undefined;
  /** The job the vendor ran `sbx-dispatch` for, read from the environment it ran it with. */
  readonly job: Config.Config<Omit<AgentJob, "repeated">>;
  readonly answerOf: (dispatchAnswer: DispatchAnswer) => DispatchOutput;
}
