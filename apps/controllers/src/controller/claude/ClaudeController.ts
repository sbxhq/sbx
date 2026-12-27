import { AgentJobOperations, BranchName } from "@sbx/contract";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import {
  ControllerSignal,
  DispatchAnswer,
  type DispatchOutput,
  type VendorController,
  type VendorJob,
} from "../VendorController.ts";
import startMessageRunnerScript from "./start-message-runner.sh" with { type: "text" };

/** In the image: `spawn-runner` there is a link to `sbx-dispatch` (apps/controllers/Dockerfile). */
const HOOKS_DIRECTORY = "/usr/local/lib/sbx/claude-hooks";

/**
 * `sbx-dispatch` asks sbx for up to 270 seconds, so the hook may run that long: the work order
 * stays in its memory instead of being stored until the sandbox runs. The hook's timeout plus its
 * 5-second kill grace must stay under the lease, and a stop waits for running hooks.
 */
const HOOK_TIMEOUT_SECONDS = 285;
const EXPECTED_SPAWN_SECONDS = 600;
const SHUTDOWN_DRAIN_SECONDS = HOOK_TIMEOUT_SECONDS + 10;
/** The orchestrator polls only while a hook slot is free, and every hook waits for its sandbox. */
const HOOK_CONCURRENCY = 16;

// The orchestrator logs its environment once it has read the key, then polls; a refused key ends
// it with a fatal line within a second.
const CONNECTED = /\[runner:orchestrator\] environment_id=/u;
const REFUSED =
  /\[runner:fatal\].*(rejected \(HTTP 40[13]\)|does not look like an environment secret|poll auth failed)/iu;

/** `owner/name` of a GitHub repository's URL, as `ClaudeRunner.sessionTypeOf` names it. */
const repositoryOf = (repositoryUrl: string) => {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/u.exec(repositoryUrl);
  if (match === null) return null;
  return `${match[1]}/${match[2]}`;
};

/**
 * A branch's name; a commit, tag, pull request ref or a name git refuses starts on the default
 * branch instead.
 */
const branchOf = (revision: string) => {
  const name = revision.replace(/^refs\/heads\//u, "");
  if (name.startsWith("refs/") || /^[0-9a-f]{40}$/u.test(name)) return null;
  if (!Schema.is(BranchName)(name)) return null;
  return name;
};

const optionalVariable = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map((value) => Option.getOrNull(Option.filter(value, (text) => text !== ""))),
  );

/**
 * Claude shows a person nothing a spawn hook says, only the admins' Activity tab does; what a
 * runner's checkout hook prints shows under the session's View details. So the hook accepts the
 * session and starts a runner whose checkout fails with sbx's message, 2 for a refusal and 1 for
 * what may pass; Claude retries either up to three times. Should that runner not start, the hook
 * fails with the same exit code instead.
 */
const showMessage = Effect.fnUntraced(function* (
  message: string,
  exitCode: 1 | 2,
  vendorJob: VendorJob,
) {
  const refusal: DispatchOutput = {
    stdout: "",
    stderr: `sbx: ${message}\nuser-message: ${message.replaceAll("\n", " ")}`,
    exitCode,
  };
  const workOrder = vendorJob.token;
  if (workOrder === null) return refusal;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scriptExit = yield* Effect.gen(function* () {
    const path = yield* Config.NonEmptyString("PATH");
    const home = yield* Config.NonEmptyString("HOME");
    return yield* spawner.exitCode(
      ChildProcess.make("sh", ["-c", startMessageRunnerScript], {
        env: {
          PATH: path,
          HOME: home,
          NO_COLOR: "1",
          SELF_HOSTED_RUNNER_ENVIRONMENT_SECRET: workOrder,
          SBX_MESSAGE: message,
          SBX_MESSAGE_EXIT: String(exitCode),
        },
        extendEnv: false,
        stdin: "ignore",
      }),
    );
  }).pipe(Effect.orElseSucceed(() => -1));
  if (scriptExit !== 0) return refusal;
  return {
    stdout: `sbx: told the session's person why it didn't start: ${message}`,
    stderr: "",
    exitCode: 0,
  };
});

/**
 * One `claude self-hosted-runner orchestrator` per environment key. For each session queued on
 * the environment with no runner, it runs the `spawn-runner` hook with the session in
 * `CLAUDE_RUNNER_*` variables and a single-use work order in a file, which the runner in the
 * session's sandbox registers with. Claude sends no pause or delete: a session's runner exits when
 * the session is released, and sbx pauses and deletes the sandbox on its own timers.
 */
export const ClaudeController: VendorController = {
  command: (controllerLaunch) =>
    ChildProcess.make(
      "claude",
      [
        "self-hosted-runner",
        "orchestrator",
        "--hooks-dir",
        HOOKS_DIRECTORY,
        "--hook-timeout",
        String(HOOK_TIMEOUT_SECONDS),
        "--expected-spawn-seconds",
        String(EXPECTED_SPAWN_SECONDS),
        "--shutdown-drain-sec",
        String(SHUTDOWN_DRAIN_SECONDS),
        "--hook-concurrency",
        String(HOOK_CONCURRENCY),
        "--health-port",
        "0",
      ],
      {
        env: {
          ...controllerLaunch.env,
          HOME: controllerLaunch.home,
          SELF_HOSTED_RUNNER_ENVIRONMENT_SECRET: controllerLaunch.key,
          NO_COLOR: "1",
        },
        extendEnv: false,
        cwd: controllerLaunch.home,
        stdin: "ignore",
      },
    ),
  signalOf: (line) => {
    if (REFUSED.test(line)) {
      return ControllerSignal.Refused({
        reason: line.replace(/^.*\[runner:fatal\]\s*/u, "").split(". ")[0] ?? line,
      });
    }
    if (CONNECTED.test(line)) return ControllerSignal.Connected();
    return undefined;
  },
  job: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const workOrderFile = yield* Config.NonEmptyString("CLAUDE_RUNNER_WORK_ORDER_FILE");
    const workOrder = (yield* fileSystem.readFileString(workOrderFile)).trim();
    const repositoryUrl = yield* optionalVariable("CLAUDE_RUNNER_PRIMARY_REPO_URL");
    const revision = yield* optionalVariable("CLAUDE_RUNNER_PRIMARY_REPO_REVISION");
    let sessionType: string | null = null;
    if (repositoryUrl !== null) sessionType = repositoryOf(repositoryUrl);
    let branch: string | null = null;
    if (revision !== null) branch = branchOf(revision);
    return {
      operation: AgentJobOperations.Spawn,
      sessionId: yield* Config.NonEmptyString("CLAUDE_RUNNER_SESSION_ID"),
      sessionType,
      token: Redacted.make(workOrder),
      vendorUrl: null,
      branch,
      requesterEmail: yield* optionalVariable("CLAUDE_RUNNER_ACCOUNT_EMAIL"),
      runnerId: null,
      runnerVersion: null,
      resumed: false,
    };
  }),
  answerOf: (dispatchAnswer, vendorJob) =>
    DispatchAnswer.$match(dispatchAnswer, {
      Done: ({ message }) => Effect.succeed({ stdout: message, stderr: "", exitCode: 0 }),
      Refused: ({ message }) => showMessage(message, 2, vendorJob),
      NotYet: ({ message }) => showMessage(message, 1, vendorJob),
      Unreachable: ({ message }) => showMessage(message, 1, vendorJob),
    }),
};
