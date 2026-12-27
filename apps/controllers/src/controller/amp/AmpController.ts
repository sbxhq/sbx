import { AgentJobOperation } from "@sbx/contract";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ChildProcess } from "effect/process";

import { ControllerSignal, DispatchAnswer, type VendorController } from "../VendorController.ts";

// The pinned CLI prints only "Orb provider started" when Amp accepts the token.
const CONNECTED = /\b(connected|orb provider started)\b/iu;
const NOT_CONNECTED = /\b(dis|not |re)connect/iu;
// What the pinned CLI prints, then exits 1, when Amp turns the token down.
const REFUSED = /rejected the orb provider token/iu;

/** A variable Amp sets empty or leaves out when the job has none. */
const optionalVariable = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map((value) => Option.getOrNull(Option.filter(value, (text) => text !== ""))),
  );

/**
 * One `amp orb provider` per orb provider token. Amp runs the dispatch program once per job, with
 * no arguments and the job in `ORB_*` variables, and waits up to five minutes for it.
 */
export const AmpController: VendorController = {
  command: (controllerLaunch) =>
    ChildProcess.make("amp", ["orb", "provider", controllerLaunch.dispatchProgram], {
      env: {
        ...controllerLaunch.env,
        HOME: controllerLaunch.home,
        AMP_ORB_PROVIDER_TOKEN: controllerLaunch.key,
        NO_COLOR: "1",
      },
      extendEnv: false,
      // Amp reads a workspace's settings from where it runs, so each controller runs in its own home.
      cwd: controllerLaunch.home,
      stdin: "ignore",
    }),
  signalOf: (line) => {
    if (REFUSED.test(line)) {
      return ControllerSignal.Refused({ reason: line.replace(/^Error:\s*/u, "") });
    }
    if (CONNECTED.test(line) && !NOT_CONNECTED.test(line)) return ControllerSignal.Connected();
    return undefined;
  },
  job: Config.all({
    operation: Config.schema(AgentJobOperation, "ORB_OPERATION"),
    sessionId: Config.NonEmptyString("ORB_ID"),
    sessionType: optionalVariable("ORB_TYPE"),
    token: Config.Redacted("ORB_TOKEN").pipe(Config.option, Config.map(Option.getOrNull)),
    vendorUrl: optionalVariable("AMP_URL"),
    // Amp names neither; an orb starts on the default branch, as its account's member.
    branch: Config.succeed(null),
    requesterEmail: Config.succeed(null),
    runnerId: Config.succeed(null),
    runnerVersion: Config.succeed(null),
    resumed: Config.succeed(false),
  }),
  // Amp's docs give no exit codes; a job that didn't work exits 1 and says why, which Amp's
  // provider log and the thread's setup log show.
  answerOf: (dispatchAnswer) =>
    Effect.succeed(
      DispatchAnswer.$match(dispatchAnswer, {
        Done: ({ message }) => ({ stdout: message, stderr: "", exitCode: 0 }),
        Refused: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 1 }),
        NotYet: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 1 }),
        Unreachable: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 1 }),
      }),
    ),
};
