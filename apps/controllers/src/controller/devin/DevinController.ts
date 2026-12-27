import { AgentJobOperation } from "@sbx/contract";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ChildProcess } from "effect/process";

import { ControllerSignal, DispatchAnswer, type VendorController } from "../VendorController.ts";

/** In the image: sbx's controller for Devin's outposts (`outposts.ts`). */
const OUTPOSTS_PROGRAM = "/usr/local/bin/sbx-devin-outposts";

/** Where `outposts.ts` puts a job for sbx-dispatch. */
export const DEVIN_JOB = {
  operation: "SBX_DEVIN_OPERATION",
  sessionId: "SBX_DEVIN_SESSION_ID",
  outpostName: "SBX_DEVIN_OUTPOST_NAME",
  connectToken: "SBX_DEVIN_CONNECT_TOKEN",
  gatewayUrl: "SBX_DEVIN_GATEWAY_URL",
  remoteBinarySha: "SBX_DEVIN_REMOTE_BINARY_SHA",
} as const;

const CONNECTED = /^outposts: watching /u;
const REFUSED = /^outposts: (Devin refused .*)$/u;

const optionalVariable = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map((value) => Option.getOrNull(Option.filter(value, (text) => text !== ""))),
  );

/**
 * One `sbx-devin-outposts` per service user token. A Devin session names its outpost and nothing
 * else, so the outpost's name is its session type, and it runs as the member whose token claimed it.
 */
export const DevinController: VendorController = {
  command: (controllerLaunch) =>
    ChildProcess.make(OUTPOSTS_PROGRAM, [], {
      env: {
        ...controllerLaunch.env,
        HOME: controllerLaunch.home,
        DEVIN_OUTPOSTS_TOKEN: controllerLaunch.key,
        SBX_DISPATCH_PROGRAM: controllerLaunch.dispatchProgram,
      },
      extendEnv: false,
      cwd: controllerLaunch.home,
      stdin: "ignore",
    }),
  signalOf: (line) => {
    const refused = REFUSED.exec(line);
    if (refused !== null) return ControllerSignal.Refused({ reason: refused[1] ?? line });
    if (CONNECTED.test(line)) return ControllerSignal.Connected();
    return undefined;
  },
  job: Config.all({
    operation: Config.schema(AgentJobOperation, DEVIN_JOB.operation),
    sessionId: Config.NonEmptyString(DEVIN_JOB.sessionId),
    sessionType: optionalVariable(DEVIN_JOB.outpostName),
    token: Config.Redacted(DEVIN_JOB.connectToken).pipe(
      Config.option,
      Config.map(Option.getOrNull),
    ),
    vendorUrl: optionalVariable(DEVIN_JOB.gatewayUrl),
    branch: Config.succeed(null),
    requesterEmail: Config.succeed(null),
    runnerId: Config.succeed(null),
    runnerVersion: optionalVariable(DEVIN_JOB.remoteBinarySha),
    resumed: Config.succeed(false),
  }),
  // `outposts.ts` tells the session's person a refusal itself, and releases the claim on any failure.
  answerOf: (dispatchAnswer) =>
    Effect.succeed(
      DispatchAnswer.$match(dispatchAnswer, {
        Done: ({ message }) => ({ stdout: message, stderr: "", exitCode: 0 }),
        Refused: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 2 }),
        NotYet: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 1 }),
        Unreachable: ({ message }) => ({ stdout: "", stderr: `sbx: ${message}`, exitCode: 1 }),
      }),
    ),
};
