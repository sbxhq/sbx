import type { AgentJob } from "@sbx/contract";
import type * as Config from "effect/Config";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type { HttpClient } from "effect/http";
import type * as PlatformError from "effect/PlatformError";
import type { ChildProcess, ChildProcessSpawner } from "effect/process";
import type * as Redacted from "effect/Redacted";

export type ControllerSignal = Data.TaggedEnum<{
  Connected: {};
  Refused: { readonly reason: string };
}>;
export const ControllerSignal = Data.taggedEnum<ControllerSignal>();

export type DispatchAnswer = Data.TaggedEnum<{
  Done: { readonly message: string };
  Refused: { readonly message: string };
  /** sbx was still working on it when the vendor's time for the job ran out. */
  NotYet: { readonly message: string };
  Unreachable: { readonly message: string };
}>;
export const DispatchAnswer = Data.taggedEnum<DispatchAnswer>();

export type DispatchOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

type ControllerLaunch = {
  readonly key: Redacted.Redacted;
  readonly home: string;
  readonly dispatchProgram: string;
  /** What `sbx-dispatch` needs to know whose job it is; the controller passes it on. */
  readonly env: Readonly<Record<string, string>>;
};

/** A job as the vendor asked for it, before sbx-dispatch sends it. */
export type VendorJob = Omit<AgentJob, "repeated">;

export type VendorController = {
  readonly command: (controllerLaunch: ControllerLaunch) => ChildProcess.Command;
  readonly signalOf: (line: string) => ControllerSignal | undefined;
  /**
   * The job the vendor ran `sbx-dispatch` for, read from the environment it ran it with, and from
   * the files it names there.
   */
  readonly job: Effect.Effect<
    VendorJob,
    Config.ConfigError | PlatformError.PlatformError,
    FileSystem.FileSystem
  >;
  /** What sbx-dispatch tells the vendor; it may start something that shows the person why. */
  readonly answerOf: (
    dispatchAnswer: DispatchAnswer,
    vendorJob: VendorJob,
  ) => Effect.Effect<
    DispatchOutput,
    never,
    ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient
  >;
};
